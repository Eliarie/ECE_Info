const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const commerce = {}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname + '/../src/lib/commerce.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: commerce })
const { PLAN_CATALOG, quotePaperService: quote, formatCny } = commerce

test('approved monthly plans and three tracked themes', () => {
  assert.deepEqual(Object.keys(PLAN_CATALOG), ['free', 'weekly', 'topic'])
  assert.equal(PLAN_CATALOG.free.monthlyPriceCents, 0)
  assert.equal(PLAN_CATALOG.weekly.monthlyPriceCents, 399)
  assert.equal(PLAN_CATALOG.topic.monthlyPriceCents, 599)
  assert.equal(PLAN_CATALOG.topic.trackedThemeLimit, 3)
})
test('one paper retains list price and two PAID papers pay nine tenths', () => {
  assert.equal(quote({ domestic: 1, international: 0 }).totalCents, 99)
  assert.equal(quote({ domestic: 0, international: 1 }).totalCents, 199)
  for (const [domestic, international, expected] of [[2, 0, 178], [1, 1, 268], [0, 2, 358]]) {
    const q = quote({ domestic, international })
    assert.equal(q.totalCents, expected)
    assert.equal(q.discountPercent, 10)
    assert.ok(q.totalCents > q.subtotalCents / 2, '九折 must never charge one tenth')
  }
})
test('credits are separate by region and do not contribute to discount threshold', () => {
  const q = quote({ domestic: 2, international: 1, domesticCredits: 2, internationalCredits: 0 })
  assert.equal(q.domesticCreditsUsed, 2)
  assert.equal(q.internationalCreditsUsed, 0)
  assert.equal(q.paidCount, 1)
  assert.equal(q.totalCents, 199)
  assert.equal(q.discountApplied, false)
  assert.equal(quote({ domestic: 0, international: 1, domesticCredits: 100 }).totalCents, 199)
  assert.equal(quote({ domestic: 1, international: 0, internationalCredits: 100 }).totalCents, 99)
})
test('empty and fully credited requests cost zero without a discount', () => {
  for (const q of [quote({ domestic: 0, international: 0 }), quote({ domestic: 2, international: 3, domesticCredits: 9, internationalCredits: 9 })]) {
    assert.equal(q.totalCents, 0)
    assert.equal(q.discountApplied, false)
  }
})
test('rounding occurs once on aggregate including exact half cents', () => {
  assert.equal(quote({ domestic: 2, international: 3 }).totalCents, 716) // 795 * .9 = 715.5
  assert.equal(quote({ domestic: 10, international: 0 }).totalCents, 891)
})
test('all bounded combinations obey integer-cent accounting and monotone discounts', () => {
  for (let domestic = 0; domestic <= 15; domestic++) for (let international = 0; international <= 15; international++) {
    const q = quote({ domestic, international, domesticCredits: 2, internationalCredits: 3 })
    assert.ok(Number.isSafeInteger(q.totalCents))
    assert.equal(q.originalCents, q.creditValueCents + q.discountCents + q.totalCents)
    assert.equal(q.paidCount, Math.max(0, domestic - 2) + Math.max(0, international - 3))
    assert.equal(q.totalCents, q.paidCount >= 2 ? Math.floor((q.subtotalCents * 9 + 5) / 10) : q.subtotalCents)
  }
})
test('rejects fractional, negative, nonfinite, string, boolean and excessive quantities', () => {
  for (const value of [-1, .1, NaN, Infinity, '2', true, null, undefined, 101, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => quote({ domestic: value, international: 0 }), /integer/)
  }
  for (const value of [-1, 1.5, NaN, Infinity, '2', true, 100001]) {
    assert.throws(() => quote({ domestic: 0, international: 0, domesticCredits: value }), /integer/)
    assert.throws(() => quote({ domestic: 0, international: 0, internationalCredits: value }), /integer/)
  }
  assert.throws(() => quote({ domestic: 51, international: 50 }), /at most 100/)
  assert.equal(quote({ domestic: 100, international: 0 }).totalCents, 8910)
})
test('money formatting preserves cents and rejects invalid money', () => {
  for (const [cents, value] of [[0, '¥0.00'], [1, '¥0.01'], [99, '¥0.99'], [399, '¥3.99'], [599, '¥5.99']]) assert.equal(formatCny(cents), value)
  for (const value of [-1, .1, NaN, Infinity, '99', Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => formatCny(value), /integer/)
})
test('translation is separately priced and source credits do not cover it', () => {
  assert.equal(quote({ domestic: 0, international: 1, translations: 1 }).totalCents, 299)
  assert.equal(quote({ domestic: 0, international: 10, translations: 10 }).totalCents, 2791)
  assert.equal(quote({ domestic: 0, international: 1, internationalCredits: 1, translations: 1 }).totalCents, 100)
  assert.equal(quote({ domestic: 0, international: 0, translations: 1 }).totalCents, 100)
  assert.throws(() => quote({ domestic: 0, international: 0, translations: -1 }))
  assert.throws(() => quote({ domestic: 0, international: 0, translations: 101 }))
})
