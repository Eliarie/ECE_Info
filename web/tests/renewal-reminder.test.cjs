const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const lib = {}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname + '/../src/lib/renewalReminder.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports: lib, Date, Number })
const now = Date.parse('2026-12-01T04:00:00Z')
const at = days => new Date(now + days * 86400_000).toISOString()

test('paid membership is reminded only in its last 3 days, without auto-charge', () => {
  assert.equal(lib.reminderFor({ plan: 'topic', expires_at: at(10), trial_expires_at: null }, null, now), null)
  const soon = lib.reminderFor({ plan: 'topic', expires_at: at(2), trial_expires_at: at(-20) }, null, now)
  assert.match(soon.text, /^Pro 将于.*到期，不会自动扣费$/)
  assert.equal(soon.action, '续费')
  assert.match(lib.reminderFor({ plan: 'weekly', expires_at: at(1), trial_expires_at: null }, null, now).text, /^Plus/)
})

test('trial ending is worded as a trial and offers to start', () => {
  const end = at(1)
  const trial = lib.reminderFor({ plan: 'topic', expires_at: end, trial_expires_at: end }, null, now)
  assert.match(trial.text, /试用将于.*结束/)
  assert.equal(trial.action, '开通')
})

test('lapsed paid membership is reminded for 14 days, never for never-paid accounts', () => {
  const free = { plan: 'free', expires_at: null, trial_expires_at: at(-30) }
  assert.equal(lib.reminderFor(free, null, now), null)
  assert.match(lib.reminderFor(free, at(-3), now).text, /会员已于.*到期/)
  assert.equal(lib.reminderFor(free, at(-15), now), null)
  assert.equal(lib.reminderFor(free, at(2), now), null)
  assert.equal(lib.reminderFor(null, at(-1), now), null)
})

test('each reminder has a distinct dismissal key per expiry', () => {
  const a = lib.reminderFor({ plan: 'topic', expires_at: at(1), trial_expires_at: null }, null, now)
  const b = lib.reminderFor({ plan: 'topic', expires_at: at(2), trial_expires_at: null }, null, now)
  assert.notEqual(a.key, b.key)
})
