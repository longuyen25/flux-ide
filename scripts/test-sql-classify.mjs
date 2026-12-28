/**
 * Classifier checks for the flux-sql gate.
 *
 * Run: node scripts/test-sql-classify.mjs
 *
 * The gate decides whether Claude may run a statement on the console's live
 * connection without asking, so a wrong "read-only" verdict is the one
 * failure here with no recovery. These cases exist to pin that boundary.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Compile the TS source rather than duplicating the regexes in the test — a copy
// would drift and then pass while the shipped classifier was wrong.
const dir = mkdtempSync(join(tmpdir(), 'flux-sql-test-'))
const bundle = join(dir, 'sql.mjs')
execFileSync('npx', [
  'esbuild',
  'src/shared/sql.ts',
  '--bundle',
  '--format=esm',
  `--outfile=${bundle}`,
  '--log-level=error'
])
const { isReadOnly, isDestructive, needsApproval } = await import(bundle)

const READ_ONLY = [
  'select 1',
  '  SELECT * from t',
  'select * from t;',
  '-- a comment\nselect 1',
  '/* block */ select 1',
  'with x as (select 1) select * from x',
  'show tables in schema a.b',
  'describe table t',
  'desc table t',
  'explain select * from t',
  // A column named update_ts must not read as an UPDATE.
  'select update_ts, deleted_flag from t'
]

const NEEDS_APPROVAL = [
  'insert into t values (1)',
  'update t set a = 1',
  'delete from t',
  'drop table t',
  'truncate table t',
  'merge into t using s on t.id = s.id when matched then update set a = 1',
  'create or replace table t as select 1',
  'create or replace view v as select 1',
  'alter table t add column c int',
  'grant select on t to role r',
  'revoke select on t from role r',
  'call my_proc()',
  'copy into t from @stage',
  'put file:///tmp/x @stage',
  'remove @stage/x',
  // Comment-hidden verbs must not sneak past the strip.
  '/* select */ drop table t',
  '-- select\ndelete from t',
  // A CTE that mentions a mutating verb is refused rather than trusted.
  'with x as (select 1) delete from t',
  // Unknown/unrecognised statements fail to "ask", not to "run" — the whole
  // point of the allowlist.
  'begin',
  'commit',
  'use warehouse wh',
  'set x = 1',
  'unset x',
  ''
]

const DESTRUCTIVE = ['drop table t', 'delete from t', 'truncate table t', '/* x */ DROP TABLE t']
const NOT_DESTRUCTIVE = ['insert into t values (1)', 'update t set a = 1', 'select 1']

let failures = 0
const check = (label, cond) => {
  if (!cond) {
    failures += 1
    console.log(`  ✗ ${label}`)
  }
}

console.log('isReadOnly — should run unattended:')
for (const s of READ_ONLY) check(`expected read-only: ${JSON.stringify(s)}`, isReadOnly(s) === true)

console.log('isReadOnly — should require approval:')
for (const s of NEEDS_APPROVAL)
  check(`expected approval: ${JSON.stringify(s)}`, isReadOnly(s) === false)

console.log('isDestructive:')
for (const s of DESTRUCTIVE) check(`expected destructive: ${JSON.stringify(s)}`, isDestructive(s))
for (const s of NOT_DESTRUCTIVE)
  check(`expected NOT destructive: ${JSON.stringify(s)}`, !isDestructive(s))

// needsApproval — the bridge gate (2026-08-18 policy): only deletion risk prompts.
const GATE_PROMPTS = [
  'drop table t',
  'delete from t',
  'truncate table t',
  'remove @stage/x',
  '/* select */ drop table t',
  '-- select\ndelete from t',
  // Replacing a data container silently drops the current one.
  'create or replace table t as select 1',
  'create or replace transient table t (a int)',
  'create or replace dynamic table t target_lag = \'1 h\' as select 1',
  'create or replace schema s',
  'create or replace database d',
  // ALTER paths that delete data.
  'alter table t drop column c',
  // Inline dynamic SQL that deletes must not slip through on its leading verb.
  "execute immediate 'drop table t'",
  'begin delete from t; end',
  ''
]

const GATE_AUTO = [
  // Reads run free — including ones that merely MENTION a deleting verb in a literal.
  'select 1',
  "with x as (select 1) select * from t where target_create_type <> 'DROP'",
  // Routine deploy work runs free.
  'insert into t values (1)',
  'update t set a = 1',
  'merge into t using s on t.id = s.id when matched then update set a = 1',
  'create table t (a int)',
  'create or replace view v as select 1',
  'create or replace procedure p() returns string language sql as \'select 1\'',
  'create or replace secret s type = generic_string secret_string = \'x\'',
  'create or replace task tk as select 1',
  'alter table t add column c int',
  'alter task tk resume',
  'grant select on t to role r',
  'revoke select on t from role r',
  'call my_proc()',
  'copy into t from @stage',
  'put file:///tmp/x @stage',
  'use warehouse wh',
  'begin',
  'commit'
]

console.log('needsApproval — should prompt (deletion risk):')
for (const s of GATE_PROMPTS)
  check(`expected prompt: ${JSON.stringify(s)}`, needsApproval(s) === true)

console.log('needsApproval — should run unattended:')
for (const s of GATE_AUTO)
  check(`expected auto-run: ${JSON.stringify(s)}`, needsApproval(s) === false)

const total =
  READ_ONLY.length +
  NEEDS_APPROVAL.length +
  DESTRUCTIVE.length +
  NOT_DESTRUCTIVE.length +
  GATE_PROMPTS.length +
  GATE_AUTO.length
if (failures) {
  console.log(`\nFAILED — ${failures} of ${total} cases`)
  process.exit(1)
}
console.log(`\nPASS — ${total} cases`)
