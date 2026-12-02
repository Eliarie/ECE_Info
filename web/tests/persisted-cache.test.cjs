const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const out = {}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname + '/../src/lib/persistedCache.ts', 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: out })

function memoryStorage() {
  const map = new Map()
  return {
    map,
    getItem: (key) => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) },
  }
}

test('same account reads back what it stored', () => {
  const storage = memoryStorage()
  out.writePersisted('weekly', 'user-a', 1, { title: 'full digest' }, storage, 1000)
  assert.equal(JSON.stringify(out.readPersisted('weekly', 'user-a', 1, storage, 2000)), JSON.stringify({ title: 'full digest' }))
})

test('another account or signed-out visitor never sees it, and the copy is deleted', () => {
  const storage = memoryStorage()
  out.writePersisted('weekly', 'paid-user', 1, { title: 'full digest' }, storage, 1000)
  assert.equal(out.readPersisted('weekly', 'anon', 1, storage, 2000), undefined)
  assert.equal(storage.map.size, 0)
  assert.equal(out.readPersisted('weekly', 'paid-user', 1, storage, 2000), undefined)
})

test('old format or expired copies are dropped', () => {
  const storage = memoryStorage()
  out.writePersisted('weekly', 'anon', 1, { a: 1 }, storage, 1000)
  assert.equal(out.readPersisted('weekly', 'anon', 2, storage, 2000), undefined)
  out.writePersisted('weekly', 'anon', 1, { a: 1 }, storage, 1000)
  assert.equal(out.readPersisted('weekly', 'anon', 1, storage, 1000 + out.PERSISTED_MAX_AGE_MS), undefined)
  assert.equal(storage.map.size, 0)
})

test('corrupt data, full storage or missing storage never throw', () => {
  const storage = memoryStorage()
  storage.setItem('ece_page_cache:weekly', '{not json')
  assert.equal(out.readPersisted('weekly', 'anon', 1, storage), undefined)
  assert.equal(storage.map.size, 0)
  const full = { ...memoryStorage(), setItem() { throw new Error('QuotaExceededError') } }
  assert.doesNotThrow(() => out.writePersisted('weekly', 'anon', 1, { big: true }, full))
  assert.equal(out.readPersisted('weekly', 'anon', 1, null), undefined)
  assert.doesNotThrow(() => out.writePersisted('weekly', 'anon', 1, {}, null))
})
