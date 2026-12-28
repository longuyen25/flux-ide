// Quick check: does the bundled model load and produce a sane intent summary?
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getLlama, LlamaChatSession } from 'node-llama-cpp'

const here = path.dirname(fileURLToPath(import.meta.url))
const modelPath = path.join(here, '..', 'build', 'models', 'Llama-3.2-1B-Instruct-Q4_K_M.gguf')

const SYSTEM =
  'You name what a developer is working on in a coding session, as one short ' +
  'noun phrase (4-8 words). Capture the OVERALL topic of the whole session — ' +
  "usually what the user's first request is about — not the latest single step. " +
  'Be specific: name the actual feature/system/file involved. No quotes, no ' +
  'trailing punctuation, no "The session is about". Reply with ONLY the phrase.\n\n' +
  'Examples:\n' +
  'First: "help me fix the failing auth tests" → Fixing auth service tests\n' +
  'First: "let\'s add dark mode to the settings page" → Add dark mode to settings\n' +
  'First: "debug why the nightly ETL job is dropping rows" → Debug nightly ETL row loss'

const convo = `User: resume work on the checkout page
Assistant: I'll pull up the checkout work. It has 3 components and 4 API routes built.
User: wait, the components were moved to a different branch
Assistant: Good catch. Found them on feature/checkout-v2.
User: ok restore the config files and commit them, then run the build`

const t0 = Date.now()
const llama = await getLlama()
const model = await llama.loadModel({ modelPath })
const loadMs = Date.now() - t0
const context = await model.createContext({ contextSize: 2048 })
const session = new LlamaChatSession({ contextSequence: context.getSequence(), systemPrompt: SYSTEM })

const g0 = Date.now()
const firstUser = convo.split('\n').find((l) => l.startsWith('User:')) ?? ''
const answer = await session.prompt(
  `First: ${JSON.stringify(firstUser.replace(/^User:\s*/, ''))}\n\n` +
    `Full transcript:\n${convo}\n\nOverall topic →`,
  { maxTokens: 24, temperature: 0 }
)
const genMs = Date.now() - g0

console.log('LOAD_MS=' + loadMs)
console.log('GEN_MS=' + genMs)
console.log('SUMMARY=' + JSON.stringify(answer.trim()))

await context.dispose()
await model.dispose()
await llama.dispose()
