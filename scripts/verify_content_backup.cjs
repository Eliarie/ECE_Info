// Offline content restore drill; never connects to production.
// NODE_PATH=/path/to/node_modules node scripts/verify_content_backup.cjs /private/snapshot.json
const { PGlite } = require('@electric-sql/pglite')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const quote = name => '"' + name.replaceAll('"', '""') + '"'
const types = new Set(['uuid', 'text', 'jsonb', 'boolean', 'integer', 'bigint', 'date',
  'timestamp with time zone', 'timestamp without time zone', 'double precision', 'real'])
;(async () => {
  const snapshot = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
  assert.equal(snapshot.schema_version, 1)
  assert.deepEqual(Object.keys(snapshot.tables).sort(), ['articles', 'sources', 'weekly_digests'])
  const db = new PGlite()
  try {
    const rows = {}
    for (const [name, table] of Object.entries(snapshot.tables)) {
      const columns = table.columns.map(column => {
        assert.ok(types.has(column.type), 'Unsupported column type: ' + column.type)
        return `${quote(column.name)} ${column.type}${column.not_null ? ' not null' : ''}`
      })
      await db.exec(`create table ${quote(name)} (${columns.join(',')})`)
      await db.query(`insert into ${quote(name)} select * from jsonb_populate_recordset(null::${quote(name)},$1::jsonb)`, [JSON.stringify(table.rows)])
      const count = (await db.query(`select count(*)::integer as n from ${quote(name)}`)).rows[0].n
      assert.equal(count, table.rows.length)
      const difference = await db.query(`with expected as (
          select to_jsonb(r) row from jsonb_populate_recordset(null::${quote(name)},$1::jsonb) r
        ), actual as (select to_jsonb(t) row from ${quote(name)} t)
        select row from ((select * from expected except select * from actual)
          union all (select * from actual except select * from expected)) differences`, [JSON.stringify(table.rows)])
      assert.equal(difference.rows.length, 0, name + ' content differs after restore')
      rows[name] = count
    }
    console.log(JSON.stringify({ offlineRestore: 'passed', rows, scope: 'content rows and column types; excludes auth, policies, functions and storage' }))
  } finally { await db.close() }
})().catch(error => { console.error(error.message); process.exitCode = 1 })
