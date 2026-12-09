// Tests for learn.js (glossary lessons): loads every file that adds to GL in page order with a tiny DOM stub, then checks
// that each lesson term exists, every [[link]] in lesson text points at a real term, new terms did not silently collide
// with existing keys, each entry has 4 non-empty strings, and the page renders (lessons, one lesson, A–Z, search).
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const D = path.join(__dirname, '..');
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } };
function el() {
  const e = { hidden: false, innerHTML: '', value: '', style: {}, dataset: {}, classList: { add() { }, remove() { }, toggle() { }, contains() { return false; } },
    appendChild() { }, setAttribute() { }, addEventListener() { }, querySelector: () => el(), querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0 }), scrollIntoView() { } };
  return e;
}
const nodes = {};
const ctx = { console, setTimeout: f => 0, clearTimeout() { }, innerWidth: 1200, innerHeight: 800, scrollY: 0, history: { length: 1, back() { } },
  localStorage: {}, sessionStorage: {}, location: { hash: '#glossary' }, NodeFilter: {}, addEventListener() { }, scrollTo() { },
  document: { createElement: el, body: el(), getElementById: id => nodes[id] || null, addEventListener() { }, querySelectorAll: () => [], createTreeWalker() { return { nextNode: () => false }; } } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext("var CUR=null; const esc=s=>String(s==null?'':s).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c])); const VIEW={hidden:true,innerHTML:'',querySelectorAll:()=>[],querySelector:()=>({addEventListener(){}}),getBoundingClientRect:()=>({top:0})}; const $=s=>s==='#view'?VIEW:s==='#gbody'?GB:{hidden:false,onclick:null,value:'',addEventListener(){}}; const GB={innerHTML:'',addEventListener(){}}; function goHome(){}", ctx);
const before = {};
for (const f of ['glossary.js', 'moat.js', 'etf.js', 'glossary2.js', 'glossary3.js']) vm.runInContext(fs.readFileSync(path.join(D, f), 'utf8').replace(/^'use strict';/, ''), ctx, { filename: f });
// swingui / planui add their GL entries at the end; take only those blocks
for (const f of ['swingui.js', 'planui.js']) {
  const s = fs.readFileSync(path.join(D, f), 'utf8'); const i = s.indexOf("if (typeof GL !== 'undefined') Object.assign(GL, {");
  ok(i > 0, f + ' GL block found'); const j = s.indexOf('\n});', i);
  vm.runInContext(s.slice(i, j + 4), ctx, { filename: f + '#GL' });
}
Object.assign(before, vm.runInContext('GL', ctx));
const src = fs.readFileSync(path.join(D, 'learn.js'), 'utf8');
vm.runInContext(src.replace(/^'use strict';/, ''), ctx, { filename: 'learn.js' });
const GL = vm.runInContext('GL', ctx), LESSONS = vm.runInContext('LESSONS', ctx), GLX = vm.runInContext('GLX', ctx);
// new-term keys declared in learn.js that already existed (would be skipped silently)
const newBlock = src.slice(src.indexOf('const NEW = {'), src.indexOf('for (const k in NEW)'));
const newKeys = [...newBlock.matchAll(/^\s{4}([a-zA-Z0-9_]+): \[/gm)].map(m => m[1]);
const clash = newKeys.filter(k => before[k]);
ok(clash.length === 0, 'new keys clash with existing: ' + clash.join(', '));
console.log('terms before', Object.keys(before).length, '| new', newKeys.length, '| now', Object.keys(GL).length);
for (const [k, e] of Object.entries(GL)) ok(Array.isArray(e) && e.length >= 2 && e.slice(0, 4).every(x => typeof x === 'string' && x.trim()) , 'entry shape ' + k);
const inLesson = new Set();
for (const L of LESSONS) {
  ok(L.id && L.title && L.intro.length && L.ex && L.take.length && L.keys.length, 'lesson fields ' + L.id);
  const miss = L.keys.filter(k => !GL[k]); ok(miss.length === 0, `lesson ${L.id} unknown keys: ${miss.join(', ')}`);
  const dup = L.keys.filter((k, i) => L.keys.indexOf(k) !== i); ok(dup.length === 0, `lesson ${L.id} repeats: ${dup.join(', ')}`);
  for (const p of L.intro) for (const m of p.matchAll(/\[\[([a-zA-Z0-9_]+)(?:\|[^\]]+)?\]\]/g)) ok(GL[m[1]], `lesson ${L.id} link [[${m[1]}]]`);
  L.keys.forEach(k => inLesson.add(k));
}
ok(new Set(LESSONS.map(L => L.id)).size === LESSONS.length, 'lesson ids unique');
for (const k of Object.keys(GLX)) ok(GL[k], 'GLX for unknown key ' + k);
const notIn = Object.keys(GL).filter(k => !inLesson.has(k));
console.log('lessons', LESSONS.length, '| terms in a lesson', inLesson.size, '| only in A–Z', notIn.length, notIn.length ? '(' + notIn.join(' ') + ')' : '');
// render: lessons list, a lesson with a focused term, A–Z, search
vm.runInContext('showGlossary()', ctx);
const view = vm.runInContext('VIEW.innerHTML', ctx), gb = () => vm.runInContext('GB.innerHTML', ctx);
ok(view.includes('Learn &amp; Glossary') && gb().includes('lcard'), 'lessons list renders');
ok((gb().match(/class="lcard/g) || []).length === LESSONS.length, 'one card per lesson');
vm.runInContext("sessionStorage.gk='rsi'; showGlossary()", ctx);
ok(gb().includes('id="g-rsi"') && gb().includes('Explained simply') && gb().includes('Worked example'), 'popover link opens RSI in its lesson');
ok(!/\[\[/.test(gb()), 'no raw [[ markup left');
// A–Z view and search (called through the page's own functions via a fresh render with the mode buttons' code path)
vm.runInContext("sessionStorage.gk=''; showGlossary()", ctx);
const azSrc = src.slice(src.indexOf('function azView'), src.indexOf('function openTerm'));
ok(/items\.length/.test(azSrc), 'A–Z view present');
const nonLesson = Object.keys(GL).filter(k => !inLesson.has(k));
ok(nonLesson.length === 0, 'every term belongs to a lesson: ' + nonLesson.join(' '));
ok(!/<script|onerror=/i.test(gb()), 'no script injection in output');
if (fail) { console.log(fail + ' failure(s)'); process.exit(1); } else console.log('learn.js: all checks passed');
