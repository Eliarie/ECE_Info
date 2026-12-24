const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const source = ts.transpileModule(fs.readFileSync(`${__dirname}/../src/lib/paperDrafts.ts`, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

function load(storage) {
  const exports = {}
  vm.runInNewContext(source, { exports, window: {}, URL, localStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  }, sessionStorage: { getItem: () => null, removeItem: () => {} }, require: () => ({ useSyncExternalStore: (_, getSnapshot) => getSnapshot() }) })
  return exports
}

test('deduplicates the same DOI, persists per-paper choices, and removes only the submitted paper', () => {
  const storage = new Map()
  const draft = load(storage)
  const first = { title: 'First paper', doi: 'https://doi.org/10.1234/first', region: 'international' }
  const second = { title: 'Second paper', doi: '10.1234/second', region: 'international' }
  assert.equal(draft.addPaperDraft(first), 'added')
  assert.equal(draft.addPaperDraft({ ...first, title: '第一篇论文', doi: '10.1234/FIRST' }), 'existing')
  assert.equal(draft.addPaperDraft(second), 'added')
  draft.setPaperTranslation('10.1234/second', true)
  draft.setPaperRegion('10.1234/second', 'domestic')
  const reloaded = load(storage)
  const [a, b] = reloaded.usePaperDrafts()
  assert.equal(a.translate, false)
  assert.equal(b.translate, true)
  assert.equal(b.region, 'domestic')
  assert.equal(a.selected, false)
  draft.setPaperSelection(b.key, true)
  draft.setPaperRetrieval(b.key, false)
  const picked = load(storage).usePaperDrafts().find(paper => paper.selected)
  assert.equal(picked.title, second.title)
  assert.equal(picked.retrieveOriginal, false)
  assert.equal(picked.translate, true)
  reloaded.removePaperDraft(a.key)
  assert.equal(reloaded.usePaperDrafts().length, 1)
  assert.equal(reloaded.usePaperDrafts()[0].title, second.title)
})

test('drops unsafe source links and rejects records without an identifiable title', () => {
  const draft = load(new Map())
  assert.equal(draft.normalizePaper({ title: 'A study', region: 'domestic', source: 'javascript:alert(1)' }).source, null)
  assert.equal(draft.addPaperDraft({ title: '  ', region: 'domestic' }), 'invalid')
})
