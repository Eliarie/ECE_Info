const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
function load(host = 'localhost') {
 const data = new Map([['bookmarks_pending', 'real-pending'], ['bookmark_device_id', 'real-device']])
 let network = 0
 const environment = {URL, Request, Response, URLSearchParams, window: {location: {hostname: host}}, localStorage: {getItem: k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}, fetch: async()=>{network++;return new Response('[]')}}
 function compile(name) {const out={};const code=ts.transpileModule(fs.readFileSync(__dirname+'/../src/lib/'+name+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;vm.runInNewContext(code,{...environment,exports:out,require:n=>{if(n==='./planExperience')return compile('planExperience');throw Error(n)}});return out}
 return {...compile('previewIsolation'),data,network:()=>network}
}
test('local preview refuses auth, storage, every RPC and table writes before any network request', async()=>{
 const p=load();const base='https://example.supabase.co'
 for(const [path,method] of [['/auth/v1/token','POST'],['/rest/v1/rpc/get_account_sync_id','POST'],['/rest/v1/rpc/initialize_membership','POST'],['/rest/v1/articles','POST'],['/storage/v1/object/private/a','PUT'],['/rest/v1/users','GET']]){
  const r=await p.previewReadOnlyFetch(base+path,{method});assert.equal(r.status,403,path)
 }
 assert.equal(p.network(),0)
 assert.equal((await p.previewReadOnlyFetch(base+'/rest/v1/weekly_digests?select=*')).status,200)
 assert.equal(p.network(),1)
})
test('preview writes and removals cannot enter real bookmark or device namespaces',()=>{
 const p=load();p.syncStorage.setItem('bookmarks_pending','example');p.syncStorage.setItem('bookmark_device_id','example-device');p.syncStorage.removeItem('bookmarks_pending')
 assert.equal(p.data.get('bookmarks_pending'),'real-pending');assert.equal(p.data.get('bookmark_device_id'),'real-device')
 assert.equal(p.data.get('ece_design_preview:bookmark_device_id'),'example-device')
 const live=load('public.example');live.syncStorage.setItem('bookmarks_pending','normal');assert.equal(live.data.get('bookmarks_pending'),'normal')
})
