// Prints ASCII-only SQL that turns on Alipay 即刻收 sync in Supabase.
// The private key is read locally and never printed; only a one-way hash of the
// derived server token is written to the database.
//
//   node scripts/vibe_pay_enable_sql.cjs /path/to/app-private-key.txt
//
// Run the printed SQL in the Supabase SQL Editor after the migration
// 20261129130000_add_vibe_pay_entitlements.sql has been applied.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const crypto = require('node:crypto')
const ts = require(path.join(__dirname, '../web/node_modules/typescript'))

const file = process.argv[2]
if (!file) { console.error('Usage: node scripts/vibe_pay_enable_sql.cjs /path/to/app-private-key.txt'); process.exit(1) }
const lib = {}
const source = fs.readFileSync(path.join(__dirname, '../web/src/lib/vibePay.ts'), 'utf8')
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
  exports: lib, URL, Error, Date, Promise, Array, Object, Number, String, Boolean, JSON,
  require: name => name === 'node:crypto' ? crypto : name === 'alipay-sdk' ? { AlipaySdk: class {} } : undefined,
})
let token
try { token = lib.vibeSyncToken(fs.readFileSync(file, 'utf8')) }
catch { console.error('The key file is not an RSA private key of at least 2048 bits.'); process.exit(1) }
const hash = crypto.createHash('sha256').update(token).digest('hex')
console.log(`update public.vibe_pay_settings
set sync_secret_hash = decode('${hash}', 'hex'), enabled = true
where singleton;

select enabled, product_id, plan, sync_secret_hash is not null as has_secret,
  (select enabled from public.commerce_settings where singleton) as commerce_enabled,
  public.get_vibe_pay_status() as public_status
from public.vibe_pay_settings where singleton;`)
