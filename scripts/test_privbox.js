// Self-test for scripts/privbox.js (private advice files): round trip, idempotence, wrong key, subset runs, and that a
// box made here opens with WebCrypto the way app.js opens it (key = SHA-256('data-enc|' + key), ct = ciphertext + tag).
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const P = require('./privbox');
const K = 'ssk1_testkeytestkeytestkey123', W = 'ssk1_wrongkeywrongkeywrong99';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privbox-'));
const w = (f, o) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(o)); };
const r = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const plan = { asOf: '2026-12-07', buy: [{ s: 'TEST.NS', e: 100, sl: 95 }] }, value = { built: 1, s: { 'TEST.NS': [120, 5, 70, 60, 1] } };
const summary = { built: 1, rows: [{ s: 'TEST.NS', p: 100, sw: { t: 'pullback', e: 101, sl: 96 } }, { s: 'B.NS', p: 5 }] };
const sfile = { symbol: 'TEST.NS', price: 100, swing: { t: 'pullback', why: ['x'] } };
w('plan.json', plan); w('value.json', value); w('summary.json', summary); w('s/TEST.NS.json', sfile); w('quotes.json', { q: 1 });

(async () => {
  const n1 = P.run('enc', dir, [], K);
  assert.strictEqual(n1.files, 2); assert.strictEqual(n1.fields, 2);
  assert.ok(P.isBox(r('plan.json')) && P.isBox(r('value.json')), 'advice files are boxes');
  assert.ok(P.isBox(r('summary.json').rows[0].sw) && r('summary.json').rows[0].p === 100, 'summary sw boxed, rest plain');
  assert.ok(P.isBox(r('s/TEST.NS.json').swing) && r('s/TEST.NS.json').price === 100, 's/ swing boxed, rest plain');
  assert.deepStrictEqual(r('quotes.json'), { q: 1 }, 'non-advice file untouched');
  assert.ok(P.isBox(r('lock.json')), 'lock.json written');
  assert.ok(!/TEST\.NS|pullback/.test(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')), 'no plain text left in plan.json');
  const before = fs.readFileSync(path.join(dir, 'plan.json'), 'utf8');
  const n2 = P.run('enc', dir, [], K); assert.strictEqual(n2.files + n2.fields, 0, 'second enc changes nothing');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'), before);
  assert.throws(() => P.run('dec', dir, [], W), 'wrong key must fail');
  P.run('dec', dir, ['value.json'], K);                                 // subset: only value.json
  assert.deepStrictEqual(r('value.json'), value); assert.ok(P.isBox(r('plan.json')), 'subset leaves the rest boxed');
  // WebCrypto (browser path) opens a Node box
  const sub = require('crypto').webcrypto.subtle, bx = r('plan.json');
  const kk = await sub.importKey('raw', await sub.digest('SHA-256', new TextEncoder().encode('data-enc|' + K)), 'AES-GCM', false, ['decrypt']);
  const pt = await sub.decrypt({ name: 'AES-GCM', iv: Buffer.from(bx.iv, 'base64') }, kk, Buffer.from(bx.ct, 'base64'));
  assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(pt)), plan, 'WebCrypto decrypt matches');
  const lk = r('lock.json'), lp = await sub.decrypt({ name: 'AES-GCM', iv: Buffer.from(lk.iv, 'base64') }, kk, Buffer.from(lk.ct, 'base64'));
  assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(lp)), P.LOCK);
  P.run('dec', dir, [], K);
  assert.deepStrictEqual(r('plan.json'), plan); assert.deepStrictEqual(r('summary.json'), summary); assert.deepStrictEqual(r('s/TEST.NS.json'), sfile);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('privbox: all checks passed');
})().catch(e => { console.error(e); process.exit(1); });
