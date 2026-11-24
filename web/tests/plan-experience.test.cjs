const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const exportsObject = {}
const code = ts.transpileModule(fs.readFileSync(__dirname + '/../src/lib/planExperience.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
vm.runInNewContext(code, { exports: exportsObject, URLSearchParams })
const { PLAN_EXPERIENCE, hasWeeklyAccess, hasTopicTracking, isLocalPreviewHost, initialPreviewPlan } = exportsObject

test('preview benefits distinguish weekly access from the three-topic allowance', () => {
  assert.equal(hasWeeklyAccess('free'), false)
  assert.equal(hasWeeklyAccess('weekly'), true)
  assert.equal(hasWeeklyAccess('topic'), true)
  assert.equal(hasTopicTracking('weekly'), false)
  assert.equal(hasTopicTracking('topic'), true)
  assert.equal(PLAN_EXPERIENCE.topic.topicLimit, 3)
  assert.equal(PLAN_EXPERIENCE.weekly.monthlyPriceCents, 599)
  assert.equal(PLAN_EXPERIENCE.topic.monthlyPriceCents, 999)
})

test('preview host eligibility is exact, never a suffix or URL match', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '::1']) assert.equal(isLocalPreviewHost(host), true, host)
  for (const host of ['', 'example.com', 'localhost.example.com', 'example.localhost', '127.0.0.1.example.com', 'https://localhost', '0.0.0.0']) assert.equal(isLocalPreviewHost(host), false, host)
})

test('only a valid URL plan overrides the session; unavailable or stale storage defaults to free', () => {
  assert.equal(initialPreviewPlan('?preview_plan=topic', 'weekly'), 'topic')
  assert.equal(initialPreviewPlan('?preview_plan=administrator', 'weekly'), 'weekly')
  assert.equal(initialPreviewPlan('', null), 'free')
  assert.equal(initialPreviewPlan('', 'expired-value'), 'free')
})

// Execute the provider's actual effect and event handler with a minimal hook host.
// The browser/layout integration is verified separately in the local preview.
function mountPreview({ hostname, search = '', storage }) {
  const values = []
  const effects = []
  let cursor = 0
  let mounted = false
  const react = {
    createContext: () => ({ Provider: 'context-provider' }),
    useContext: () => {},
    useState(initial) {
      const slot = cursor++
      if (!(slot in values)) values[slot] = initial
      return [values[slot], value => { values[slot] = value }]
    },
    useEffect(effect) { if (!mounted) effects.push(effect) },
    useCallback: callback => callback,
  }
  const jsx = (type, props) => ({ type, props })
  const providerExports = {}
  const providerCode = ts.transpileModule(fs.readFileSync(__dirname + '/../src/components/PlanPreviewProvider.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  vm.runInNewContext(providerCode, {
    exports: providerExports,
    window: { location: { hostname, search }, sessionStorage: storage },
    require(name) {
      if (name === 'react') return react
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (name === './SitePreferences') return { useSitePreferences: () => ({ language: 'zh' }) }
      if (name === '@/lib/planExperience') return exportsObject
      throw new Error(`Unexpected provider dependency: ${name}`)
    },
  })
  const render = () => { cursor = 0; return providerExports.default({ children: 'page' }).props.value }
  render()
  mounted = true
  effects.forEach(effect => effect())
  return { read: render }
}

test('external hosts ignore preview query, storage, and attempted identity changes', () => {
  const forbiddenStorage = { getItem() { assert.fail('External host read storage') }, setItem() { assert.fail('External host wrote storage') } }
  const preview = mountPreview({ hostname: 'research.example.com', search: '?preview_plan=topic', storage: forbiddenStorage })
  assert.equal(preview.read().enabled, false)
  preview.read().setPlan('topic')
  assert.equal(preview.read().plan, 'free')
})

test('local selection survives provider remounts and remains interactive when storage is denied', () => {
  const data = new Map()
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
  const firstPage = mountPreview({ hostname: 'localhost', storage })
  assert.equal(firstPage.read().enabled, true)
  firstPage.read().setPlan('weekly')
  const nextPage = mountPreview({ hostname: 'localhost', storage })
  assert.equal(nextPage.read().plan, 'weekly')
  const denied = { getItem() { throw new Error('Storage denied') }, setItem() { throw new Error('Storage denied') } }
  const privatePage = mountPreview({ hostname: '127.0.0.1', search: '?preview_plan=topic', storage: denied })
  assert.equal(privatePage.read().plan, 'topic')
  privatePage.read().setPlan('free')
  assert.equal(privatePage.read().plan, 'free')
})
