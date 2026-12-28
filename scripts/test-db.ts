/**
 * Exercises the real driver layer (src/main/db) outside Electron.
 *
 * Run: npm run test-db
 * Read-only: lists metadata and runs SELECTs only. Nothing here mutates.
 */
import { loadConnections, registry } from '../src/main/db/index'

async function main(): Promise<void> {
  const conns = loadConnections()
  console.log(
    'connections:',
    conns.map((c) => `${c.id} (role=${c.role}, wh=${c.warehouse})`).join(' | ') || '(none)'
  )
  if (!conns.length) throw new Error('no key-pair connection found in ~/.snowflake/connections.toml')

  const t0 = Date.now()
  const db = await registry.get(conns[0].id)
  console.log(`connected in ${Date.now() - t0}ms`)
  console.log('identity:', await db.identity())

  const cats = await db.listCatalogs()
  console.log(`catalogs: ${cats.length} →`, cats.slice(0, 6).join(', '))

  const cat = process.env.FLUX_TEST_DB ?? cats[0]
  const schemas = await db.listSchemas(cat)
  console.log(`schemas in ${cat}: ${schemas.length} →`, schemas.slice(0, 6).join(', '))

  const schema = schemas[0]
  const tables = await db.listTables(cat, schema)
  console.log(`objects in ${cat}.${schema}: ${tables.length} →`)
  for (const t of tables.slice(0, 5)) console.log(`   ${t.kind.padEnd(16)} ${t.name}`)

  if (tables.length) {
    const cols = await db.listColumns(cat, schema, tables[0].name)
    console.log(`columns of ${tables[0].name}: ${cols.length} →`)
    for (const c of cols.slice(0, 6)) console.log(`   ${c.name.padEnd(32)} ${c.type}`)
  }

  console.log('roles:', (await db.listRoles()).length, '· warehouses:', (await db.listWarehouses()).length)

  // Value normalisation — every cell must be a scalar the grid can render.
  const res = await db.query(
    `select 1::int i, 1.5::float f, 'x' s, current_timestamp() ts, null n,
            to_date('2026-01-01') d, to_variant(object_construct('a',1)) v, 1 a, 2 a`
  )
  console.log('columns:', res.columns.map((c) => `${c.name}:${c.type}`).join(', '))
  console.log('row:', JSON.stringify(res.rows[0]))
  const kinds = [...new Set(res.rows[0].map((v) => (v === null ? 'null' : typeof v)))]
  console.log('cell kinds present:', kinds.join(', '), kinds.every((k) => k !== 'object') ? '✓ all scalar' : '✗ OBJECT LEAKED')
  console.log('duplicate col names kept:', res.columns.filter((c) => c.name === 'A').length === 2 ? '✓ both' : '✗ collapsed')

  // Row cap + truncation flag.
  const capped = await db.query('select seq4() n from table(generator(rowcount => 5000))', {
    maxRows: 100
  })
  console.log(
    `cap: asked 100, got ${capped.rows.length}, server rowCount=${capped.rowCount}, truncated=${capped.truncated}`,
    capped.rows.length === 100 && capped.truncated ? '✓' : '✗'
  )

  // Role switching (the UI picker path).
  const original = (await db.identity()).role
  const other = (await db.listRoles()).find((r) => r !== original)
  if (other) {
    await db.useRole(other)
    console.log('after useRole:', (await db.identity()).role)
    await db.useRole(original)
    console.log('switched back:', (await db.identity()).role)
  }

  // Cancellation.
  const reqId = 'cancel-probe'
  const slow = db.query('call system$wait(20)', { requestId: reqId })
  await new Promise((r) => setTimeout(r, 1200))
  await db.cancel(reqId)
  await slow.then(
    () => console.log('cancel: ✗ query completed anyway'),
    (e) => console.log('cancel: ✓ rejected →', String(e.message).slice(0, 60))
  )

  await registry.closeAll()
  console.log('closed cleanly')
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(1)
})
