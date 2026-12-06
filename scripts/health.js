'use strict';
// ===== Daily data-health check (Stage 3 of the analyst review, 7 Dec 2026) =====
// Scans the app's own data after each refresh for figures that look wrong and lists the stocks affected, so a bad reading
// is seen before it misleads a decision. Writes data/health.json, shown in the app at #health (⚙ Settings → Data health).
//   { built, n: stocks scanned, checks: [{ id, sev: 'high'|'mid'|'low', title, why, n, s: [[SYM, detail]] (max 80) }], jobs: [...] }
// Nothing here changes any figure: it only reports. Runs in data.yml after valuegen.js (needs value.json and bands.json).
const fs = require('fs'), path = require('path');
const OUT = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const readJ = f => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch { return null; } };
const isNum = v => typeof v === 'number' && isFinite(v);
const DAY = 86400, NOW = Date.now() / 1000;
const ageDays = iso => iso ? (NOW - Date.parse(iso + 'T00:00:00Z') / 1000) / DAY : Infinity;
const base = s => s.replace(/\.(NS|BO)$/, '');

function run() {
  const sum = readJ('summary.json'); if (!sum || !sum.rows) { console.log('health: no summary.json - skipped'); return null; }
  const val = readJ('value.json') || {}, bands = readJ('bands.json'), cov = readJ('corp/coverage.json');
  const C = {}, add = (id, sev, title, why) => C[id] = C[id] || { id, sev, title, why, n: 0, s: [] };
  const hit = (id, sym, detail) => { const c = C[id]; c.n++; if (c.s.length < 80) c.s.push([sym, detail]); };
  add('shp', 'mid', 'Shareholding pattern out of date', 'The latest promoter / FII / DII figures are from a quarter that ended more than 7 months ago — the company may have stopped filing on NSE, or the reader missed its newer filings. Ownership filters and the plan may use old figures.');
  add('own', 'high', 'Ownership adds up to more than 100%', 'Promoter + FII + DII holdings come to over 100% of the company — one of the readings is wrong (often a filing read in the wrong unit).');
  add('unitfix', 'low', 'Quarterly figures auto-corrected for units', 'The exchange filing was in lakhs / thousands / crores while the app expected rupees; the refresh rescaled it. Usually right, but worth checking against the results PDF.');
  add('qjump', 'high', 'A quarter looks misread', 'One quarter\'s revenue is over 50× (or under 1/50 of) the median of its other quarters, in a company that usually sells ₹10 crore or more a quarter —usually a unit mistake, not a real change. Growth, P/E and the earnings scans may be wrong.');
  add('ratio', 'mid', 'Impossible-looking ratio', 'P/E below 2 or above 300, P/B below 0.05 or above 100, or ROE beyond ±100%. The app marks these red; usually a missed split, a bad EPS or a near-zero equity.');
  add('eps', 'mid', 'No EPS or P/E for a large / mid company', 'A Large or Mid cap with no earnings per share — the P/E, value score and fair value can\'t be worked out.');
  add('price', 'mid', 'Price not updated for 10+ days', 'No new closing price in 10 days — suspended, delisted, or the price source dropped it.');
  add('band', 'low', 'No price band on file', 'An NSE stock missing from NSE\'s daily price-band list, so the plan can\'t warn about circuit limits for it.');
  add('altman', 'low', 'Altman Z far outside its normal range', 'Z below −5 or above 60 usually means one balance-sheet figure was read wrongly rather than a real extreme; the distress check for these is unreliable.');
  add('beneish', 'low', 'Beneish M-score extreme', 'M above 0 is far past the −1.78 warning line. Real manipulation is possible, but a misread year (merger, demerger, unit change) is more common. Read the annual report.');

  const rows = sum.rows.filter(r => /\.(NS|BO)$/.test(r.s));
  for (const r of rows) {
    const S = base(r.s), nse = r.s.endsWith('.NS');
    if (nse && r.proQ && ageDays(r.proQ) > 213) hit('shp', r.s, `latest quarter ${r.proQ}`);
    const own = (r.pro || 0) + (r.fii || 0) + (r.dii || 0);
    if (own > 100.5) hit('own', r.s, `promoter ${r.pro ?? '–'} + FII ${r.fii ?? '–'} + DII ${r.dii ?? '–'} = ${own.toFixed(1)}%`);
    const W = [];
    if (r.pe > 0 && (r.pe < 2 || r.pe > 300)) W.push(`P/E ${r.pe.toFixed(1)}`);
    if (isNum(r.pb) && r.pb > 0 && (r.pb < 0.05 || r.pb > 100)) W.push(`P/B ${r.pb.toFixed(2)}`);
    if (isNum(r.roe) && Math.abs(r.roe) > 1) W.push(`ROE ${(r.roe * 100).toFixed(0)}%`);
    if (W.length) hit('ratio', r.s, W.join(', '));
    if ((r.cap === 'Large' || r.cap === 'Mid') && !isNum(r.eps) && !isNum(r.pe)) hit('eps', r.s, `${r.cap} cap`);
    if (nse && bands && bands.b && !(S in bands.b)) hit('band', r.s, 'not in NSE\'s list');
    const k = val.k && val.k[r.s];
    if (k && isNum(k[1]) && (k[1] < -5 || k[1] > 60)) hit('altman', r.s, `Z'' ${k[1]}`);
    if (k && isNum(k[2]) && k[2] > 0) hit('beneish', r.s, `M ${k[2]}`);
    // the stock file: price age, unit fixes, quarter jumps
    let d; try { d = JSON.parse(fs.readFileSync(path.join(OUT, 's', r.s + '.json'), 'utf8')); } catch { continue; }
    const h = d.hist || [], lt = h.length ? h[h.length - 1][0] : null;
    if (lt && (NOW - lt) / DAY > 10) hit('price', r.s, `last close ${new Date(lt * 1000).toISOString().slice(0, 10)}`);
    if (d.fundNSE && d.fundNSE.unit) hit('unitfix', r.s, `${d.fundNSE.unit} figure${d.fundNSE.unit > 1 ? 's' : ''} rescaled`);
    const q = ((d.fund || {}).quarterlyTotalRevenue || []).filter(x => isNum(x[1]) && x[1] > 0);
    if (q.length >= 4) {
      for (let i = Math.max(0, q.length - 4); i < q.length; i++) {
        const o = q.filter((_, j) => j !== i).map(x => x[1]).sort((a, b) => a - b), med = o[o.length >> 1], x = q[i][1] / med;
        if (med >= 1e8 && (x > 50 || x < 0.02)) { hit('qjump', r.s, `quarter ${q[i][0]}: revenue ${x > 1 ? x.toFixed(0) + '×' : '1/' + (1 / x).toFixed(0)} of usual`); break; }
      }
    }
  }
  // the exchange-data job's own diagnostics (build_corp.py coverage.json)
  const jobs = [];
  if (cov) {
    const ageH = (NOW - (cov.built || 0)) / 3600;
    if (ageH > 36) jobs.push(['high', `Exchange-data job last finished ${Math.round(ageH / 24)} day(s) ago — filings, shareholding and pledges are not being refreshed.`]);
    const id = cov.instDiag || {};
    // a quiet run reads only a few new filings (4 failed vs 3 read is noise): report only real breakage
    if (id.fail >= 20 && id.fail >= (id.parsed || 0)) jobs.push(['mid', `Shareholding filings: ${id.fail} could not be read vs ${id.parsed || 0} read in the last run${(id.errs || [])[0] ? ` (e.g. ${String(id.errs[0]).slice(0, 80)})` : ''}.`]);
    const pd = cov.pledgeDiag || {};
    if (pd.empty > 200 && !pd.rows) jobs.push(['low', `NSE's pledge list came back empty for ${pd.empty} companies — pledge figures fall back to the shareholding filings.`]);
  } else jobs.push(['mid', 'The exchange-data job\'s coverage file is missing.']);
  if (!bands) jobs.push(['mid', 'NSE\'s price-band file is missing — circuit warnings are off today.']);
  if (!val.k) jobs.push(['low', 'value.json has no health-check scores (valuegen.js did not run).']);
  const checks = Object.values(C).filter(c => c.n).sort((a, b) => ({ high: 0, mid: 1, low: 2 }[a.sev] - { high: 0, mid: 1, low: 2 }[b.sev]) || b.n - a.n);
  for (const c of checks) c.s.sort((a, b) => a[0].localeCompare(b[0]));
  const o = { built: Math.floor(NOW), n: rows.length, checks, jobs };
  fs.writeFileSync(path.join(OUT, 'health.json'), JSON.stringify(o));
  console.log('health:', rows.length, 'stocks |', checks.map(c => `${c.id} ${c.n}`).join(', ') || 'no problems', '|', jobs.length, 'job note(s)');
  return o;
}
if (require.main === module) run();
module.exports = { run };
