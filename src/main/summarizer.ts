import { recentConversation } from './transcript'
import { resolveModelPath } from './model'

const SYSTEM_PROMPT =
  'You name what a developer is working on in a coding session, as one short ' +
  'noun phrase (4-8 words). Capture the OVERALL topic of the whole session — ' +
  "usually what the user's first request is about — not the latest single step. " +
  'Be specific: name the actual feature/system/file involved. No quotes, no ' +
  'trailing punctuation, no "The session is about". Reply with ONLY the phrase.\n\n' +
  'Examples:\n' +
  'First: "help me fix the failing auth tests" → Fixing auth service tests\n' +
  'First: "let\'s add dark mode to the settings page" → Add dark mode to settings\n' +
  'First: "debug why the nightly ETL job is dropping rows" → Debug nightly ETL row loss'

// node-llama-cpp is ESM-only; import lazily so a missing model/binary never
// blocks app startup. The model holds ~1GB while loaded, so we run one summary
// at a time — but QUEUE requests rather than drop them, so an on-mount burst
// across several sessions all get summarized instead of only the first.
let queue: Promise<string | null> = Promise.resolve(null)

/**
 * Reject degenerate model output so we never show garbage as a tab title:
 *  - too few letters (e.g. "!!!!", digits/symbols only),
 *  - a single character repeated ("aaaaaa"),
 *  - an echo of the prompt scaffold ("Full transcript:", "Overall topic").
 * A real summary has words; these do not.
 */
function isSaneSummary(s: string): boolean {
  if (!s) return false
  const letters = (s.match(/\p{L}/gu) || []).length
  if (letters < 3) return false
  if (/^(.)\1{4,}$/.test(s)) return false
  if (/\b(full transcript|overall topic)\b/i.test(s) || /^first:/i.test(s)) return false
  return true
}

/**
 * Model-free fallback: the session's first user message is a good statement of
 * intent. Clean it up and truncate at a word boundary. Used when the local
 * model is unavailable or produces unusable output.
 */
function heuristicTitle(convo: string): string | null {
  const userLines = convo
    .split('\n')
    .filter((l) => l.startsWith('User:'))
    .map((l) => l.replace(/^User:\s*/, '').replace(/\s+/g, ' ').trim())
  // Skip slash-command scaffolding (Claude injects <local-command-*>, caveats,
  // and `/cmd` echoes as "user" turns) — the first real prose states intent.
  const isNoise = (t: string): boolean =>
    t.length < 3 || t.startsWith('<') || t.startsWith('/') || /^caveat\b/i.test(t)
  const text = userLines.find((t) => !isNoise(t)) ?? ''
  if (!text) return null
  if (text.length <= 52) return text
  const cut = text.slice(0, 52)
  const sp = cut.lastIndexOf(' ')
  return (sp > 20 ? cut.slice(0, sp) : cut).trim() + '…'
}

export function isAvailable(): boolean {
  return resolveModelPath() !== null
}

/**
 * Produce a short intent summary of the session, or null if unavailable/failed.
 * Serialized through a queue so concurrent callers don't load the model at once.
 */
export function summarizeSession(cwd: string, sessionId?: string): Promise<string | null> {
  const run = queue.then(() => runSummary(cwd, sessionId))
  queue = run.catch(() => null) // keep the chain alive even if one fails
  return run
}

/** The actual load → generate → dispose; nothing stays resident. */
async function runSummary(cwd: string, sessionId?: string): Promise<string | null> {
  const convo = await recentConversation(cwd, sessionId)
  if (!convo) return null

  // If the model isn't available at all, use the heuristic straight away.
  const mPath = resolveModelPath()
  if (!mPath) return heuristicTitle(convo)

  let llama: { dispose: () => Promise<void> } | undefined
  let model: { dispose: () => Promise<void> } | undefined
  let context: { dispose: () => Promise<void> } | undefined
  try {
    const { getLlama, LlamaChatSession } = await import('node-llama-cpp')
    llama = await getLlama()
    model = await (llama as any).loadModel({ modelPath: mPath })
    context = await (model as any).createContext({ contextSize: 2048 })
    const session = new LlamaChatSession({
      contextSequence: (context as any).getSequence(),
      systemPrompt: SYSTEM_PROMPT
    })
    const firstUser = (convo.split('\n').find((l) => l.startsWith('User:')) ?? '').replace(
      /^User:\s*/,
      ''
    )
    const answer = await session.prompt(
      `First: ${JSON.stringify(firstUser)}\n\nFull transcript:\n${convo}\n\nOverall topic →`,
      // A repetition penalty stops this 1B model's degenerate failure mode where
      // it emits a single token over and over (e.g. "!!!!!!"); it doesn't hurt
      // normal output. temperature 0 keeps summaries stable across runs.
      {
        maxTokens: 24,
        temperature: 0,
        repeatPenalty: { penalty: 1.3, frequencyPenalty: 0.3, presencePenalty: 0.3 }
      }
    )
    const clean = answer
      .trim()
      .replace(/\*+/g, '') // model sometimes wraps output in markdown bold
      .replace(/^["'`]+|["'`.]+$/g, '')
      .split('\n')[0]
      .slice(0, 80)
      .trim()
    // The 1B model's Metal inference is unreliable inside Electron (it can
    // degenerate to repeated tokens even on good input). If the output isn't a
    // sane summary, fall back to a heuristic derived from the first user
    // message, so the tab still shows something meaningful.
    return isSaneSummary(clean) ? clean : heuristicTitle(convo)
  } catch {
    return heuristicTitle(convo)
  } finally {
    try {
      await context?.dispose()
      await model?.dispose()
      await llama?.dispose()
    } catch {
      /* ignore */
    }
  }
}
