// Private app (7 Dec 2026): everything that reads like advice — buy / watch lists, entries, stops, targets, the history
// test and the paper portfolio — is published only as AES-256-GCM boxes {v:2, iv, ct}, readable with the owner's key.
// The rest of the data branch (prices, results, ratios) stays plain: it is public market data, not advice.
//   node scripts/privbox.js enc <dataDir> [file …]   encrypt before publishing (also writes lock.json, the app's key check)
//   node scripts/privbox.js dec <dataDir> [file …]   decrypt the copy a job read from the data branch, so scripts can use it
// [file …] limits the run to those top-level files (e.g. value.json for the quotes loop). Both directions skip what is
// already in the target form, so running twice is harmless.
// Key: env ALERTS_KEY (repo secret, made by the app's Alerts page). Data key = SHA-256('data-enc|' + ALERTS_KEY), separate
// from the alerts key derivation. app.js decrypts with WebCrypto in exactly the same way.
'use strict';
const c = require('crypto'), fs = require('fs'), path = require('path');

const FILES = ['plan.json', 'swing.json', 'momentum.json', 'dma.json', 'value.json', 'backtest.json', 'planstats.json', 'track.json'];
// advice fields inside otherwise public files: summary.json rows[].sw (swing entry/stop/targets), s/<SYM>.json .swing
const ROW_FIELDS = { 'summary.json': ['sw'] }, S_FIELDS = ['swing'];
const LOCK = { ok: 'stock-search' };

const isBox = o => !!o && typeof o === 'object' && !Array.isArray(o) && o.v === 2 && typeof o.iv === 'string' && typeof o.ct === 'string' && Object.keys(o).length === 3;
const keyFrom = k => c.createHash('sha256').update('data-enc|' + k).digest();
function enc(obj, key) {
  const iv = c.randomBytes(12), ci = c.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([ci.update(JSON.stringify(obj), 'utf8'), ci.final(), ci.getAuthTag()]);
  return { v: 2, iv: iv.toString('base64'), ct: ct.toString('base64') };
}
function dec(bx, key) {
  const b = Buffer.from(bx.ct, 'base64'), d = c.createDecipheriv('aes-256-gcm', key, Buffer.from(bx.iv, 'base64'));
  d.setAuthTag(b.subarray(b.length - 16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]).toString('utf8'));
}
const readJ = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return undefined; } };
const writeJ = (f, o) => fs.writeFileSync(f, JSON.stringify(o));

// one pass over a data folder. mode 'enc' | 'dec'. Returns counts; throws on a box that will not open (wrong key).
function run(mode, dir, only, K) {
  const key = keyFrom(K), want = f => !only || !only.length || only.includes(f), n = { files: 0, fields: 0 };
  const conv = v => mode === 'enc' ? (isBox(v) ? v : enc(v, key)) : (isBox(v) ? dec(v, key) : v);
  for (const f of FILES) {
    if (!want(f)) continue; const p = path.join(dir, f), j = readJ(p); if (j === undefined) continue;
    const o = conv(j); if (o !== j) { writeJ(p, o); n.files++; }
  }
  for (const [f, flds] of Object.entries(ROW_FIELDS)) {
    if (!want(f)) continue; const p = path.join(dir, f), j = readJ(p); if (!j || !Array.isArray(j.rows)) continue; let ch = 0;
    for (const r of j.rows) for (const k of flds) if (r && r[k] !== undefined) { const o = conv(r[k]); if (o !== r[k]) { r[k] = o; ch++; } }
    if (ch) { writeJ(p, j); n.fields += ch; }
  }
  const sd = path.join(dir, 's');
  if (want('s/') && fs.existsSync(sd)) for (const f of fs.readdirSync(sd)) {
    if (!f.endsWith('.json')) continue; const p = path.join(sd, f), j = readJ(p); if (!j || typeof j !== 'object') continue; let ch = 0;
    for (const k of S_FIELDS) if (j[k] !== undefined && j[k] !== null) { const o = conv(j[k]); if (o !== j[k]) { j[k] = o; ch++; } }
    if (ch) { writeJ(p, j); n.fields += ch; }
  }
  if (mode === 'enc' && !only?.length) writeJ(path.join(dir, 'lock.json'), enc(LOCK, key));
  return n;
}
module.exports = { run, isBox, enc, dec, keyFrom, FILES, LOCK };

if (require.main === module) {
  const [mode, dir, ...only] = process.argv.slice(2);
  if (!['enc', 'dec'].includes(mode) || !dir) { console.error('usage: privbox.js enc|dec <dataDir> [file …]'); process.exit(1); }
  const K = (process.env.ALERTS_KEY || '').trim();
  // never publish advice in plain text: without the key the publish step must stop
  if (!K) { console.error('ALERTS_KEY is not set - cannot ' + (mode === 'enc' ? 'encrypt (refusing to publish advice in plain text)' : 'decrypt')); process.exit(2); }
  if (!fs.existsSync(dir)) { console.error('no folder ' + dir); process.exit(1); }
  try { const n = run(mode, dir, only, K); console.log(`privbox ${mode}: ${n.files} file(s), ${n.fields} field(s)`); }
  catch (e) { console.error('privbox ' + mode + ' failed (wrong key?): ' + e.message); process.exit(3); }
}
