#!/usr/bin/env node
'use strict';
// Unit tests for the Stage 3 additions (7 Dec 2026): income tax on trades (planport.js tradeTax), the fraud / distress
// scores and own-history P/E (checks.js), circuit and F&O-ban warnings (planrules.js) and the data-health check (health.js).
// Synthetic data, no network. Run by check.yml through test_all.js.
const fs = require('fs'), os = require('os'), path = require('path');
global.isNum = v => typeof v === 'number' && isFinite(v); global.last = a => a[a.length - 1];   // checks.js uses the app's helpers
const PP = require('../planport.js'), CK = require('../checks.js'), P = require('./planrules.js');
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } else console.log('ok  ', m); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ---- 1. tax on trades
{
  const Y = PP.tradeTax([
    { buy: '2025-05-01', sell: '2025-06-01', qty: 100, bp: 100, sp: 150 },    // short-term gain ~₹5,000
    { buy: '2025-05-01', sell: '2025-08-01', qty: 100, bp: 100, sp: 80 },     // short-term loss ~₹2,000
    { buy: '2024-01-01', sell: '2025-09-01', qty: 1000, bp: 100, sp: 300 },   // long-term gain ~₹2 lakh
    { buy: '2026-04-10', sell: '2026-05-01', qty: 50, bp: 200, sp: 150 }]);   // next year: a loss only
  ok(Y.length === 2 && Y[0].label === '2025-26' && Y[1].label === '2026-27', 'grouped by financial year (April–March)');
  const y = Y[0];
  ok(y.n === 3 && y.gross === 203000, 'profit before charges = sum of (sell − buy)');
  ok(y.fees > 0 && y.fees < 1000, 'charges counted (' + y.fees + ')');
  // short-term 5,000 − 2,000 ≈ 2,900 after charges, taxed 20%; long-term ≈ 2,00,000 − 1,25,000 exempt taxed 12.5%; + 4% cess
  const want = (y.stTaxed * 0.20 + y.ltTaxed * 0.125) * 1.04;
  ok(near(y.tax, want, 2) && y.ltTaxed > 74000 && y.ltTaxed < 75100, 'STCG 20% + LTCG 12.5% above ₹1.25 lakh + cess (' + y.tax + ')');
  ok(Y[1].tax === 0 && Y[1].carry > 2400, 'a year with only losses pays nothing and carries the loss forward (' + Y[1].carry + ')');
  const Z = PP.tradeTax([{ buy: '2024-01-10', sell: '2024-03-10', qty: 100, bp: 100, sp: 200 }]);
  ok(Z[0].label === '2023-24' && near(Z[0].tax, Z[0].stTaxed * 0.15 * 1.04, 2), 'sales before 23 Jul 2024 taxed at the old 15%');
  const L = PP.tradeTax([{ buy: '2025-04-10', sell: '2025-05-10', qty: 100, bp: 100, sp: 50 }, { buy: '2025-01-10', sell: '2026-02-10', qty: 100, bp: 100, sp: 3000 }]);
  ok(L[0].stTaxed === 0 && L[0].ltTaxed < 290000 - 125000 - 4000, 'a short-term loss is set off against long-term gains');
  ok(PP.tradeTax([]).length === 0 && PP.tradeTax([{ qty: 0 }]).length === 0, 'empty / bad input → no rows');
}

// ---- 2. Piotroski / Altman / Beneish on a synthetic company
{
  const yrs = ['2022-03-31', '2023-03-31', '2024-03-31', '2025-03-31'];
  const A = (vals) => yrs.map((d, i) => [d, vals[i]]);
  const healthy = { symbol: 'GOOD.NS', currency: 'INR', price: 500, fund: {
    annualNetIncome: A([80, 90, 100, 115].map(x => x * 1e7)), annualOperatingCashFlow: A([90, 100, 120, 130].map(x => x * 1e7)),
    annualTotalAssets: A([800, 850, 900, 950].map(x => x * 1e7)), annualTotalDebt: A([100, 90, 80, 70].map(x => x * 1e7)), annualLongTermDebt: A([80, 70, 60, 50].map(x => x * 1e7)),
    annualCurrentAssets: A([300, 320, 350, 380].map(x => x * 1e7)), annualCurrentLiabilities: A([150, 150, 150, 150].map(x => x * 1e7)),
    annualStockholdersEquity: A([500, 560, 630, 710].map(x => x * 1e7)), annualTotalLiabilitiesNetMinorityInterest: A([300, 290, 270, 240].map(x => x * 1e7)),
    annualGrossProfit: A([300, 340, 390, 450].map(x => x * 1e7)), annualTotalRevenue: A([1000, 1100, 1200, 1350].map(x => x * 1e7)),
    annualAccountsReceivable: A([100, 108, 115, 125].map(x => x * 1e7)), annualNetPPE: A([300, 310, 320, 330].map(x => x * 1e7)),
    annualReconciledDepreciation: A([30, 31, 32, 33].map(x => x * 1e7)), annualSellingGeneralAndAdministration: A([100, 108, 115, 125].map(x => x * 1e7)),
    annualEBIT: A([120, 135, 150, 170].map(x => x * 1e7)), annualRetainedEarnings: A([300, 360, 430, 510].map(x => x * 1e7)),
    annualDilutedAverageShares: A([1e8, 1e8, 1e8, 1e8]), annualDilutedEPS: A([8, 9, 10, 11.5]) } };
  const pf = CK.piotroski(healthy), az = CK.altmanZ(healthy), bm = CK.beneishM(healthy);
  ok(pf && !pf.na && pf.score >= 7 && pf.zone === 'strong', 'growing, deleveraging company scores Piotroski ≥ 7 (' + (pf && pf.score) + ')');
  ok(az && !az.na && az.z > 5.85 && az.zone === 'safe', "Altman Z'' in the safe zone (" + (az && az.z) + ')');
  ok(bm && !bm.na && bm.m < -1.78 && !bm.flag, 'Beneish M below −1.78, not flagged (' + (bm && bm.m) + ')');
  // liabilities that don't match the balance sheet → no Altman score rather than a wrong one
  const bad = JSON.parse(JSON.stringify(healthy)); bad.fund.annualTotalLiabilitiesNetMinorityInterest = A([30, 29, 27, 24].map(x => x * 1e7));
  ok(CK.altmanZ(bad).na, "Altman Z'' refused when liabilities ≠ assets − equity");
  ok(CK.piotroski({ symbol: 'X.NS', fund: {} }).na, 'no data → Piotroski n/a');
}

// ---- 3. plan: lower circuit and F&O ban warnings
{
  const DAY = 86400, t0 = 1700000000;
  const doc = f => { const hist = [], ohlc = []; for (let i = 0; i < 400; i++) { const c = f(i), t = t0 + i * DAY; hist.push([t, c]); if (i >= 320) ohlc.push([t, c * 0.997, c * 1.01, c * 0.99, c, i === 399 ? 3.5e6 : 2e6]); } return { hist, ohlc, hl52: null }; };
  const up = doc(i => 100 * Math.pow(1.0018, i) * (1 + 0.02 * Math.sin(i / 3.2)));
  const ctx = { niftyR3m: 0.02, now: t0 + 400 * DAY, regimeScore: 70, stats: null, ind: { rank: 2, of: 50 } };
  const row = x => ({ s: 'T.NS', n: 'T', cap: 'Large', rs: 90, mcap: 5e11, pe: 25, pp: 0, ...x });
  const b5 = P.evaluate(up, row({ band: 5 }), null, ctx), b20 = P.evaluate(up, row({ band: 20 }), null, ctx), ban = P.evaluate(up, row({ band: 0, ban: '2026-12-07' }), null, ctx);
  ok(b5 && b5.plan && b5.plan.lc > 0 && b5.plan.lc < b5.plan.E, 'lower circuit price attached to the plan');
  ok(b5 && b5.warn.some(w => /lower circuit/.test(w) && /stop-loss may not fill/.test(w)), '5% band: stop-loss may not fill warning');
  ok(b20 && !b20.warn.some(w => /lower circuit/.test(w)), '20% band with a normal stop: no lower-circuit warning');
  ok(ban && ban.warn.some(w => /F&O ban/.test(w)), 'F&O ban warning (' + (ban && ban.warn.join('; ')) + ')');
  ok(ban && ban.ban === '2026-12-07' && ban.fno === true && b5.fno === false, 'ban date and F&O flag passed to the plan card');
}

// ---- 4. data-health check on a tiny data folder
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-')); fs.mkdirSync(path.join(dir, 's'));
  const now = Math.floor(Date.now() / 1000), q = (v, n = 6) => Array.from({ length: n }, (_, i) => [`202${4 + (i >> 2)}-0${3 * (i % 4) + 3}-30`.replace('-012', '-12'), v[i] ?? v[0]]);
  const rows = [
    { s: 'OK.NS', cap: 'Large', pe: 20, eps: 10, pro: 50, fii: 20, dii: 15, proQ: '2026-09-30' },
    { s: 'OWN.NS', cap: 'Mid', pe: 20, eps: 5, pro: 71.31, fii: 71.31, dii: 6.5, proQ: '2026-09-30' },
    { s: 'OLD.NS', cap: 'Small', pe: 20, eps: 2, pro: 40, proQ: '2018-12-31' },
    { s: 'NOEPS.NS', cap: 'Large', proQ: '2026-09-30' }, { s: 'NEWCO.NS', cap: 'Large', proQ: '2026-09-30' },
    { s: 'PE.BO', cap: 'Small', pe: 900, eps: 0.1 },
    { s: 'QTR.NS', cap: 'Mid', pe: 20, eps: 3, proQ: '2026-09-30' }];
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ rows }));
  fs.writeFileSync(path.join(dir, 'bands.json'), JSON.stringify({ b: { OK: 20, OWN: 20, OLD: 5, NOEPS: 0, QTR: 10 } }));
  for (const r of rows) fs.writeFileSync(path.join(dir, 's', r.s + '.json'), JSON.stringify({ hist: [[now - 2 * 86400, 100]], fund: { quarterlyTotalRevenue: r.s === 'QTR.NS' ? q([5e9, 5.2e9, 5.1e9, 5e9, 4.9e9, 5e6, 5.1e9]) : q([5e9]), quarterlyNetIncome: q([5e8], r.s === 'NEWCO.NS' ? 2 : 6) } }));
  const prev = process.env.DATA_DIR; process.env.DATA_DIR = dir; delete require.cache[require.resolve('./health.js')];
  const log = console.log; console.log = () => { }; const H = require('./health.js').run(); console.log = log;
  if (prev === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prev;
  const ids = c => ((H.checks.find(x => x.id === c) || {}).s || []).map(x => x[0]);
  ok(ids('own').join() === 'OWN.NS', 'ownership above 100% found');
  ok(ids('shp').join() === 'OLD.NS', 'shareholding from 2018 found as out of date');
  ok(ids('eps').join() === 'NOEPS.NS', 'large company without EPS found');
  ok(ids('ratio').join() === 'PE.BO', 'P/E 900 found as an impossible-looking ratio');
  ok(ids('qjump').join() === 'QTR.NS', 'a quarter 1/1000 of usual found as misread');
  ok(!H.checks.some(c => c.s.some(x => x[0] === 'OK.NS')), 'a clean stock is not listed');
  ok(fs.existsSync(path.join(dir, 'health.json')), 'health.json written');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- 5. results.js: a quarter filed in Rs million and read as Rs lakh (sales and profit both 10x too small) keeps its
//         filed EPS and gets profit and sales scaled back (IGIL Jun-2026), and a second pass changes nothing
{
  const R = require('./results.js'), sh = 432e6;
  const qs = [['2025-09-30', 1.30e9, 3.04e9, 3.0], ['2025-12-31', 1.35e9, 3.20e9, 3.11], ['2026-03-31', 1.80e9, 3.69e9, 4.16], ['2026-06-30', 1.657e8, 3.708e8, 3.84], ['2026-09-30', 1.86e9, 3.98e9, 4.3]];
  R.restate(qs, [], [], null); const r = qs[3];
  ok(near(r[1], 1.657e9, 1e6) && near(r[2], 3.708e9, 1e6) && r[3] === 3.84, 'whole quarter read 10x too small: profit and sales rescaled, filed EPS kept (' + r.slice(1, 4).join(' / ') + ')');
  const before = JSON.stringify(qs); R.restate(qs, [], [], null);
  ok(JSON.stringify(qs) === before, 'a second pass leaves the repaired quarter as it is');
  void sh;
}

console.log(fail ? `\n${fail} FAILED` : '\nall Stage 3 tests passed'); process.exit(fail ? 1 : 0);
