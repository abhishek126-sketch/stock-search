'use strict';
// ===== Score filter: screen every stock in the built-in list by rule-based scores (home tab "🎯 Score filter") =====
// Scores are computed in the browser from summary.json (one row per stock), using the same thresholds as the
// 25-point report wherever that data exists. Criteria that need full history (cash flow, dividends, inventory,
// R&D, margin stability) are not in the summary, so these "quick scores" can differ from the stock page's report.
const SCL = v => isNum(v) ? Math.max(0, Math.min(1, v)) : undefined;
const sLin = (v, bad, good) => isNum(v) ? SCL((v - bad) / (good - bad)) : undefined;
function sTable(C) {  // C: [weight, score 0..1 | undefined]; needs >= 40% of the weight to give a score (same rule as the report)
  const W = C.reduce((s, c) => s + c[0], 0), av = C.filter(c => isNum(c[1])), Wa = av.reduce((s, c) => s + c[0], 0);
  return Wa >= W * 0.4 ? av.reduce((s, c) => s + c[0] * c[1], 0) / Wa * 100 : undefined;
}
const SCORES = [
  ['ov', 'Overall', 'Weighted mix of the scores below: Quality 25 · Growth 20 · GARP 20 · Value 15 · CANSLIM 10 · Momentum 10 · Ownership 10 (needs at least half of that weight to have data).'],
  ['q', 'Quality', 'Buffett-style: ROE (8% → 18%), operating margin (8% → 20%), low debt (D/E 1.0 → 0.3), moat proxy (ROCE 10% → 25% or gross margin 20% → 45%); banks: ROE, bad loans (gross NPA 6% → 1.5%, net NPA 2% → 0.5%) and capital (CET1 9% → 14%) from their results filings; finance companies: ROE and leverage (D/E 7 → 3); earnings quality: operating cash flow vs EBITDA over 3 years (40% → 70%), other income as a share of profit before tax (35% → 20% or less), operating margin vs last year (−2 → +2 pts).'],
  ['v', 'Value', 'How cheap the price is for what the company earns and pays out: P/E (25 → 12), Graham’s P/E × P/B (45 → 22.5), EV / EBITDA (16 → 8), free-cash-flow yield (0 → 6%), dividend yield (0 → 3%), low debt (D/E 1.0 → 0.5). A loss-making company gets no points for P/E.'],
  ['g', 'Growth', 'Fisher-style: revenue CAGR (0 → 15%/yr), profit CAGR (0 → 15%/yr), profit growing faster than sales (−5 → +2 pts).'],
  ['l', 'GARP', 'Lynch-style: PEG = P/E ÷ profit growth % (2 → 1), growth in the 20–40% sweet spot, debt (D/E 1.0 → 0.35), P/E not stretched (40 → 20).'],
  ['c', 'CANSLIM', "Share of CANSLIM letters passed (stocks with at least 5 of 7 letters checkable)."],
  ['m', 'Momentum', 'Relative strength percentile (1–99) within the same market: 40% 3-month, 20% 6-month, 40% 1-year return.'],
  ['o', 'Ownership', 'India: promoters + FIIs + DIIs together (50% → 70%), FII + DII change in the last quarter (−1 → +1 pt), promoter stake over a year (cut of 3 pts → steady), promoter pledge (20% → none). From NSE shareholding filings.']];
const SCW = { q: 25, g: 20, l: 20, v: 15, c: 10, m: 10, o: 10 };
let SCROWS = null, SCBUILT = -1;
function scoreRow(r) {
  const fin = isFinD({ sector: r.sec, industry: r.ind }), india = mktOf(r.s) === 'IN';
  const loss = isNum(r.eps) ? r.eps <= 0 : false, pe = loss ? undefined : (r.pe > 0 ? r.pe : undefined), de = fin ? undefined : r.de;
  const o = { ...r, fin };
  // banks/financials: margins, debt and ROCE don't apply (as in the report). Quality = ROE, plus for banks the quality of
  // the loan book (gross / net NPA) and the capital buffer (CET1) from their results filings, and for finance companies
  // (NBFCs, housing finance) how much borrowed money sits on each rupee of equity (analyst review, 7 Dec 2026)
  const nbfc = fin && /credit|mortgage/i.test(r.ind || '');
  o.q = fin ? sTable([[20, sLin(r.roe, 0.08, 0.18)], [10, sLin(r.roe, 0.1, 0.17)], [15, sLin(r.gnpa, 0.06, 0.015)], [10, sLin(r.nnpa, 0.02, 0.005)],
      [10, sLin(r.cet1, 0.09, 0.14)], [10, nbfc ? sLin(r.de, 7, 3) : undefined]])
    : sTable([[20, sLin(r.roe, 0.08, 0.18)], [15, sLin(r.om, 0.08, 0.2)], [15, sLin(de, 1, 0.3)],
      [10, isNum(r.roce) || isNum(r.gm) ? Math.max(sLin(r.roce, 0.1, 0.25) || 0, sLin(r.gm, 0.2, 0.45) || 0) : undefined],
      [10, sLin(r.cfoE, 0.4, 0.7)], [10, sLin(r.oiP, 0.35, 0.2)], [5, sLin(r.omCh, -0.02, 0.02)]]);
  // Value (rebuilt 7 Dec 2026): measures of price against earnings, cash and payouts. The old version also scored company
  // size and 0-3% profit growth, so a large, stagnant company scored "cheap"; EV / EBITDA and free-cash-flow yield are not
  // used for financials (their debt is raw material and cash flows follow deposits and loans)
  o.v = sTable([[15, loss ? 0 : sLin(pe, 25, 12)], [12.5, loss ? 0 : isNum(pe) && r.pb > 0 ? sLin(pe * r.pb, 45, 22.5) : undefined],
    [12.5, fin ? undefined : isNum(r.evE) ? sLin(r.evE, 16, 8) : undefined], [12.5, fin ? undefined : sLin(r.fcfY, 0, 0.06)],
    [7.5, sLin(r.dy, 0, 0.03)], [10, sLin(de, 1, 0.5)]]);
  o.g = sTable([[25, sLin(r.revG, 0, 0.15)], [15, sLin(r.niG, 0, 0.15)], [10, isNum(r.niG) && isNum(r.revG) ? sLin(r.niG - r.revG, -0.05, 0.02) : undefined]]);
  const peg = isNum(pe) && r.niG > 0 ? pe / (r.niG * 100) : undefined;
  o.peg = peg;
  o.l = sTable([[40, loss ? 0 : isNum(peg) ? sLin(peg, 2, 1) : isNum(r.niG) && r.niG <= 0 ? 0 : undefined], [20, isNum(r.niG) ? (r.niG > 0.4 ? 0.5 : sLin(r.niG, 0, 0.2)) : undefined],
    [15, sLin(de, 1, 0.35)], [10, loss ? 0 : sLin(pe, 40, 20)]]);
  o.c = r.co >= 5 ? r.cs / r.co * 100 : undefined;
  o.m = isNum(r.rs) && (isNum(r.r3m) || isNum(r.r1y)) ? r.rs : undefined;
  // ownership (India): strong hands together, institutions adding or cutting last quarter, promoter selling, pledge
  const plg = isNum(r.pp) ? r.pp : r.plz ? 0 : undefined;
  o.strong = isNum(r.pro) && isNum(r.fii) && isNum(r.dii) ? r.pro + r.fii + r.dii : undefined;
  o.o = india ? sTable([[35, sLin(o.strong, 50, 70)], [30, sLin(r.instQ, -1, 1)], [20, sLin(r.proCh, -3, 0)], [15, sLin(plg, 20, 0)]]) : undefined;
  const parts = Object.keys(SCW).filter(k => isNum(o[k])), pw = parts.reduce((s, k) => s + SCW[k], 0);
  o.ov = pw >= 50 ? parts.reduce((s, k) => s + o[k] * SCW[k], 0) / pw : undefined;
  // promoter holding (NSE shareholding pattern; Yahoo "insiders" as an approximation when that's missing, e.g. BSE-only) and pledge
  o.proV = isNum(r.pro) ? r.pro : isNum(r.proY) ? r.proY : undefined; o.proX = !isNum(r.pro) && isNum(r.proY);
  o.plV = isNum(r.pp) ? r.pp : r.plz ? 0 : undefined;
  return o;
}
function scoreRows() {
  if (SCROWS && SCBUILT === SUMMARY.built) return SCROWS;
  SCROWS = SUMMARY.rows.filter(r => !(r.cap || '').startsWith('ETF')).map(scoreRow); SCBUILT = SUMMARY.built; return SCROWS;
}
// pro = minimum promoter holding %, pl = maximum pledge % ('' any, '0' none), proUp = promoter stake not cut by 1+ pt in a year
// fiiT = FII holding trend over ~1 year: '' any, 'inc' (+0.5 pt or more), 'dec' (−0.5 pt or more), 'flat'
const SCDEF = { mk: 'IN', cap: 'All', sec: '', min: {}, sort: ['ov', -1], q: '', pro: 0, pl: '', proUp: false, fiiT: '', fv: '', strongOnly: false, dd: '', ddY: 3, sm: '', hc: '', peH: '' };
// 📉 fall from peak (24 Nov 2026): dd = '' any | minimum % below the highest close of the last ddY years (1–5). Peaks come from
// summary rows pk = [1y, 2y, 3y, 4y, 5y] (build_data.py peaks(): a one-day spike doesn't count), hy = years of price history.
const DD_OPTS = [['', 'Fall from peak: any'], ...[10, 20, 30, 40, 50, 60, 70, 80, 90].map(v => [String(v), '≥ ' + v + '% below peak'])], DDY_OPTS = [1, 2, 3, 4, 5];
// 💎 fair value (value.json via alerts.js loadValue): fv = '' any | '0' at or below fair value | '10' / '20' / '30' that % below; strongOnly = the value-alert strong list
const FV_OPTS = [['', 'Fair value: any'], ['0', 'At or below fair value'], ['10', '≥ 10% below fair value'], ['20', '≥ 20% below fair value'], ['30', '≥ 30% below fair value']];
const FII_OPTS = [['', 'FII trend: any'], ['inc', 'FII increasing ▲'], ['dec', 'FII decreasing ▼'], ['flat', 'FII flat']];
// Stage 3 (7 Dec 2026). sm = smart money: 'mf' mutual funds raised their stake ≥ 0.25 pt last quarter, 'pb' promoters were net
// buyers on the open market in 90 days, 'any' either. hc = health checks from value.json k (checks.js): 'ok' no distress (Altman)
// and no manipulation flag (Beneish), 'strong' that plus Piotroski ≥ 7. peH = P/E within the cheapest 25% / 10% of its own 5 years.
const SM_OPTS = [['', 'Smart money: any'], ['any', 'Mutual funds or promoters buying'], ['mf', 'Mutual funds raised stake'], ['pb', 'Promoters bought (90 days)']];
const HC_OPTS = [['', 'Health checks: any'], ['ok', 'No distress / manipulation flag'], ['strong', 'Flag-free + Piotroski ≥ 7']];
const PEH_OPTS = [['', 'P/E vs own history: any'], ['25', 'P/E in its cheapest 25%'], ['10', 'P/E in its cheapest 10%']];
const smOk = (r, m) => { const mf = isNum(r.mfCh) && r.mfCh >= 0.25, pb = (r.pB90 || 0) > Math.max(1e6, 2 * (r.pS90 || 0)); return m === 'mf' ? mf : m === 'pb' ? pb : mf || pb; };
const fiiTrend = r => !isNum(r.fiiCh) ? '' : r.fiiCh >= 0.5 ? 'inc' : r.fiiCh <= -0.5 ? 'dec' : 'flat';
let SCF = Object.assign({}, SCDEF, LS.get('scf', {})), SCN = 50;
const SCPRESETS = [
  ['⭐ Top overall', { ov: 65 }, ['ov', -1]],
  ['🏰 Quality', { q: 70, v: 0 }, ['q', -1]],
  ['💰 Value', { v: 65 }, ['v', -1]],
  ['🌱 Growth', { g: 70 }, ['g', -1]],
  ['⚖️ GARP', { l: 65 }, ['l', -1]],
  ['🚀 Momentum', { m: 80, c: 55 }, ['m', -1]],
  ['🛡️ Promoter-backed', { q: 50 }, ['proV', -1], { pro: 50, pl: '5', proUp: true }, 'IN'],
  ['🌍 FIIs buying', { q: 50 }, ['fiiCh', -1], { fiiT: 'inc' }, 'IN'],
  ['💎 Near fair value', {}, ['mos', -1], { fv: '0', strongOnly: true }, 'IN'],
  ['🧠 Smart money', { q: 50 }, ['mfCh', -1], { sm: 'any', hc: 'ok' }, 'IN'],
  ['🩺 Cheap vs own past', { q: 50 }, ['peP', 1], { peH: '25', hc: 'ok' }, 'IN']];
const PRO_OPTS = [0, 25, 40, 50, 60, 70, 75], PL_OPTS = [['', 'Pledge: any'], ['0', 'Pledge: none'], ['5', 'Pledge ≤ 5%'], ['10', 'Pledge ≤ 10%'], ['25', 'Pledge ≤ 25%']];
// which scores rest on which doubtful field (for red marking in the table)
const SC_USES = { pe: ['v', 'l', 'ov'], pb: ['v', 'ov'], r1y: ['m', 'c', 'ov'], roe: ['q', 'ov'], p: ['v', 'l', 'm', 'ov'] };
function scDoubt(W) { const o = {}; for (const [f, why] of Object.entries(W)) for (const k of SC_USES[f] || []) (o[k] = o[k] || []).push(why); return o; }
const scCol = s => !isNum(s) ? '#94a3b8' : s >= 65 ? '#15803d' : s >= 45 ? '#a16207' : '#b91c1c';
const scCell = s => isNum(s) ? `<b style="color:${scCol(s)}">${Math.round(s)}</b>` : '<span class="mut">–</span>';
function scSave() { LS.set('scf', SCF); }
const sgq = k => typeof gq === 'function' ? gq(k) : '';   // tappable "?" (plain-language glossary)
const SC_GK = { ov: 'scov', q: 'scq', v: 'scv', g: 'scg', l: 'garp', c: 'canslim', m: 'scm' };
function proCell(r) {
  if (!isNum(r.proV)) return '<span class="mut">–</span>';
  if (r.proX) return `<span class="doubt" title="Yahoo Finance 'insiders' — an approximation of the promoter group (NSE shareholding data not available for this stock)">${r.proV.toFixed(1)} ⚠</span>`;
  const ch = isNum(r.proCh) ? `<br><small class="${r.proCh <= -1 ? 'dn' : r.proCh >= 1 ? 'up' : 'mut'}" title="change over about a year">${r.proCh >= 0 ? '+' : ''}${r.proCh.toFixed(1)}${r.proCh <= -1 ? ' ⚠' : ''}</small>` : '';
  return `<span${r.proV < 25 ? ' class="dn" title="low promoter holding"' : ''}>${r.proV.toFixed(1)}</span>${ch}`;
}
function fiiCell(r) {
  if (!isNum(r.fii)) return '<span class="mut" title="FII holding not read yet for this stock">–</span>';
  const t = fiiTrend(r), q = r.fiiQ ? new Date(r.fiiQ + 'T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : '';
  const ch = isNum(r.fiiCh) ? `<br><small class="${t === 'inc' ? 'up' : t === 'dec' ? 'dn' : 'mut'}" title="change over the last ${r.fiiN || ''} quarters">${t === 'inc' ? '▲ +' : t === 'dec' ? '▼ ' : ''}${r.fiiCh.toFixed(1)}</small>` : '<br><small class="mut" title="only one quarter read so far">1 qtr</small>';
  return `<span title="FII / FPI holding${q ? ', ' + q : ''}">${r.fii.toFixed(1)}</span>${ch}`;
}
function plCell(r, sus) {
  if (isNum(r.pp)) return `<b style="color:${r.pp > 25 ? '#b91c1c' : r.pp > 5 ? '#b45309' : '#15803d'}">${r.pp.toFixed(1)}${r.pp > 5 ? ' ⚠' : ''}</b>`;
  if (r.plz) return sus ? `<span class="doubt" title="NSE returned 'no pledge' for every company in the latest update — uncertain">0? ⚠</span>` : '<span class="up">0</span>';
  return `<span class="mut" title="${r.s.endsWith('.BO') ? 'not available for BSE-only stocks' : 'not fetched yet'}">–</span>`;
}
async function renderScores(box) {
  if (!SUMMARY || !SUMMARY.rows.length) { box.innerHTML = `<p>${NA} — summary data could not be loaded.</p>`; return; }
  const all = scoreRows(), mk = SCF.mk, ql = (SCF.q || '').toLowerCase();
  const inMk = all.filter(r => mktOf(r.s) === mk);
  const caps = mk === 'IN' ? ['All', 'Large', 'Mid', 'Small', 'Micro', 'Other', 'Penny'] : ['All'];
  if (!caps.includes(SCF.cap)) SCF.cap = 'All';
  const secs = [...new Set(inMk.map(r => r.sec).filter(Boolean))].sort();
  if (SCF.sec && !secs.includes(SCF.sec)) SCF.sec = '';
  let rows = inMk.filter(r => (SCF.cap === 'All' || (SCF.cap === 'Penny' ? r.pn : r.cap === SCF.cap)) && (!SCF.sec || r.sec === SCF.sec));
  if (ql) rows = rows.filter(r => r.s.toLowerCase().includes(ql) || (r.n || '').toLowerCase().includes(ql));
  const act = Object.entries(SCF.min).filter(([, v]) => v > 0);
  rows = rows.filter(r => act.every(([k, v]) => isNum(r[k]) && r[k] >= v));
  // promoter holding & pledge filters (India only; stocks without the data are left out when a filter is set)
  const india = mk === 'IN', nPro = india ? (SCF.pro > 0) + (SCF.pl !== '') + !!SCF.proUp + !!SCF.fiiT + (SCF.fv !== '') + !!SCF.strongOnly + !!SCF.sm + !!SCF.hc + !!SCF.peH : 0;
  const nFii = india ? inMk.filter(r => isNum(r.fiiCh)).length : 0;
  if (india) {
    if (SCF.fiiT) rows = rows.filter(r => fiiTrend(r) === SCF.fiiT);
    if (SCF.pro > 0) rows = rows.filter(r => isNum(r.proV) && r.proV >= SCF.pro);
    if (SCF.pl !== '') rows = rows.filter(r => isNum(r.plV) && r.plV <= +SCF.pl);
    if (SCF.proUp) rows = rows.filter(r => isNum(r.proCh) && r.proCh > -1);
    // fair value and margin of safety on the latest price (live quote / exchange close), from the nightly value.json
    if (typeof loadValue === 'function' && !VALUE) loadValue().then(() => { if (document.getElementById('sct')) renderScores(box); });
    if (typeof VALUE !== 'undefined' && VALUE && VALUE.s) for (const r of inMk) { const f = VALUE.s[r.s], px = typeof curPrice === 'function' && isNum(curPrice(r.s)[0]) ? curPrice(r.s)[0] : r.p;
      r.fvV = f ? f[0] : undefined; r.strong = f ? f[4] : 0; r.mos = f && isNum(px) ? (1 - px / f[0]) * 100 : undefined; }
    if (SCF.strongOnly) rows = rows.filter(r => r.strong);
    if (SCF.fv !== '') rows = rows.filter(r => isNum(r.mos) && r.mos >= +SCF.fv);
    // health checks and own-history P/E (value.json k: [Piotroski, Altman Z'', Beneish M, P/E percentile, P/B percentile])
    if (VALUE && VALUE.k) for (const r of inMk) { const k = VALUE.k[r.s]; r.pf = k ? k[0] : undefined; r.az = k ? k[1] : undefined; r.bm = k ? k[2] : undefined; r.peP = k ? k[3] : undefined; }
    if (SCF.sm) rows = rows.filter(r => smOk(r, SCF.sm));
    if (SCF.hc) rows = rows.filter(r => !(isNum(r.az) && r.az < 4.35) && !(isNum(r.bm) && r.bm > -1.78) && (SCF.hc !== 'strong' || (isNum(r.pf) && r.pf >= 7)) && (isNum(r.pf) || isNum(r.az)));
    if (SCF.peH) rows = rows.filter(r => isNum(r.peP) && r.peP <= +SCF.peH);
  }
  // fall from the highest close of the chosen span, on the latest price (live quote in market hours, else the close)
  const dY = DDY_OPTS.includes(+SCF.ddY) ? +SCF.ddY : 3, nPk = inMk.filter(r => Array.isArray(r.pk)).length, ddFrom = new Date(Date.now() - dY * 365.25 * 864e5).toISOString().slice(0, 10);
  for (const r of inMk) { const pk = Array.isArray(r.pk) ? r.pk[dY - 1] : undefined, px = typeof curPrice === 'function' && isNum(curPrice(r.s)[0]) ? curPrice(r.s)[0] : r.p;
    r.pkV = isNum(pk) && pk > 0 ? Math.max(pk, isNum(px) ? px : 0) : undefined; r.ddV = isNum(r.pkV) && isNum(px) ? (1 - px / r.pkV) * 100 : undefined;
    // a one-day fall no price band allows inside the span (jq from build_data.py): probably an unadjusted split / bonus / demerger
    r.ddQ = Array.isArray(r.jq) ? r.jq.filter(j => j[0] >= ddFrom).pop() : undefined; }
  if (SCF.dd !== '') rows = rows.filter(r => isNum(r.ddV) && r.ddV >= +SCF.dd);
  const ddOn = SCF.dd !== '' || SCF.sort[0] === 'ddV';
  if (typeof CORPCOV !== 'undefined' && CORPCOV === null && india) { CORPCOV = {}; getJSON(DATA + 'corp/coverage.json').then(c => { CORPCOV = c; if (document.getElementById('sct')) renderScores(box); }).catch(() => { }); }
  const plSus = typeof pledgeSuspect === 'function' && pledgeSuspect();
  const [sk, sd] = SCF.sort;
  rows.sort((a, b) => { const x = sk === 'n' ? (a.n || a.s).toLowerCase() : a[sk], y = sk === 'n' ? (b.n || b.s).toLowerCase() : b[sk]; if (!isNum(x) && sk !== 'n') return 1; if (!isNum(y) && sk !== 'n') return -1; return (x < y ? -1 : x > y ? 1 : 0) * sd || (b.ov ?? -1) - (a.ov ?? -1); });  // ties (many 100s) -> higher Overall first
  const shown = rows.slice(0, SCN);
  const th = (k, l) => `<th data-ss="${k}" style="cursor:pointer;user-select:none">${l}${sk === k ? (sd > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  const slider = ([k, l, why]) => { const v = SCF.min[k] || 0; return `<div class="scs"><label title="${esc(why)}"><span>${l}${sgq(SC_GK[k])}</span><b id="scv-${k}">${v ? '≥ ' + v : 'any'}</b></label><input type="range" min="0" max="95" step="5" value="${v}" data-min="${k}" aria-label="Minimum ${l} score"></div>`; };
  box.innerHTML = `<style>.scg{display:grid;grid-template-columns:repeat(2,1fr);gap:6px 14px;margin:8px 0}@media(min-width:700px){.scg{grid-template-columns:repeat(4,1fr)}}.scs label{display:flex;justify-content:space-between;font-size:13px;cursor:help}.scs input{width:100%;accent-color:var(--pri)}.scbar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}.scbar select,.scbar input[type=text]{padding:7px;border:1px solid var(--line);border-radius:8px;font-size:14px;background:#fff;max-width:100%}.scbar input[type=text]{flex:1;min-width:140px;width:auto}#sct td:not(:first-child),#sct th:not(:first-child){text-align:center}</style>
  <div class="tabs">${['IN', 'US'].map(m => `<button data-smk="${m}" class="${m === mk ? 'on' : ''}">${m === 'IN' ? '🇮🇳 India' : '🇺🇸 US (S&P 500)'}</button>`).join('')}</div>
  <div class="tabs">${SCPRESETS.map(([l], i) => `<button data-sp="${i}">${l}${/Promoter-backed/.test(l) ? sgq('promback') : /FIIs buying/.test(l) ? sgq('fiibuy') : ''}</button>`).join('')}<button data-sp="reset" class="btn sec" style="border:0">↺ Reset</button></div>
  <div class="scbar">${caps.length > 1 ? `<select id="sccap" aria-label="Market-cap group">${caps.map(c => `<option value="${c}" ${c === SCF.cap ? 'selected' : ''}>${c === 'All' ? 'All sizes' : c === 'Other' ? 'Other listed' : c === 'Penny' ? '⚠️ Penny (under ₹50)' : c + ' cap'}</option>`).join('')}</select>` : ''}
  <select id="scsec" aria-label="Sector"><option value="">All sectors</option>${secs.map(s => `<option ${s === SCF.sec ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
  <input type="text" id="scq" placeholder="Name or symbol…" value="${esc(SCF.q || '')}"></div>
  ${india ? `<div class="scbar"><select id="scpro" aria-label="Minimum promoter holding">${PRO_OPTS.map(v => `<option value="${v}" ${+SCF.pro === v ? 'selected' : ''}>${v ? 'Promoter ≥ ' + v + '%' : 'Promoter: any'}</option>`).join('')}</select>${sgq('promoter')}
  <select id="scpl" aria-label="Maximum promoter pledge">${PL_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.pl === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${sgq('pledge')}
  <select id="scfii" aria-label="FII holding trend">${FII_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.fiiT === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${sgq('fiitrend')}
  <label class="mut" style="font-size:13px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="scup" ${SCF.proUp ? 'checked' : ''}> Promoter stake not cut (by 1+ pt in a year)</label></div>
  <div class="scbar"><select id="scfv" aria-label="Price vs fair value">${FV_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.fv === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
  <label class="mut" style="font-size:13px;display:flex;align-items:center;gap:4px" title="${esc((typeof VALUE !== 'undefined' && VALUE && VALUE.rule) || '')}"><input type="checkbox" id="scstr" ${SCF.strongOnly ? 'checked' : ''}> Fundamentally strong only</label>
  <select id="scsm" aria-label="Smart money">${SM_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.sm === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${sgq('smartmoney')}
  <select id="schc" aria-label="Fraud and distress checks">${HC_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.hc === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${sgq('beneish')}
  <select id="scpeh" aria-label="P/E against its own history">${PEH_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.peH === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${sgq('pehist')}
  ${typeof scanDialog === 'function' && (SCF.fv !== '' || SCF.strongOnly) ? `<button class="btn sec" id="scScan" style="padding:4px 10px">💎 Notify me when a new stock joins</button>` : ''}</div>
  ${(SCF.fv !== '' || SCF.strongOnly) && typeof VALUE !== 'undefined' && VALUE && VALUE.rule ? `<p class="mut" style="margin:4px 0;font-size:12px">Fair value = median of the stock page's valuation methods (DCF, Graham number and growth formula, sector P/E, earnings power, dividends, justified P/B) at default assumptions, recalculated nightly. Strong = ${esc(VALUE.rule)}. A fair value is an estimate — check the 💡 Intrinsic value section before acting.</p>` : ''}
  ${SCF.sm && inMk.filter(r => isNum(r.mfCh) || r.pB90 != null).length < 200 ? `<p class="mut" style="margin:4px 0">Mutual-fund holdings and insider trades are read from each company's exchange filings and fill in over the next few days.</p>` : ''}
  ${(SCF.hc || SCF.peH) && !(VALUE && VALUE.k) ? `<p class="mut" style="margin:4px 0">The health checks and own-history P/E arrive with tonight's data refresh.</p>` : ''}
  ${SCF.fiiT && nFii < 200 ? `<p class="mut" style="margin:4px 0">FII trend is available for ${nFii.toLocaleString()} stocks so far — it is read from each company's quarterly shareholding filing and fills in over the next few days.</p>` : ''}
  ${plSus && SCF.pl !== '' ? `<p class="doubt" style="text-decoration:none;margin:4px 0">⚠ Pledge data is uncertain right now: NSE returned "no pledge" for every company in the latest update, so the pledge filter may let pledged companies through.</p>` : ''}` : ''}
  <div class="scbar"><select id="scdd" aria-label="Fall from peak">${DD_OPTS.map(([v, l]) => `<option value="${v}" ${SCF.dd === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
  <select id="scddy" aria-label="Peak within">${DDY_OPTS.map(y => `<option value="${y}" ${dY === y ? 'selected' : ''}>peak within ${y} year${y > 1 ? 's' : ''}</option>`).join('')}</select>${sgq('ddpk')}</div>
  ${ddOn && nPk ? `<p class="mut" style="margin:4px 0;font-size:12px">Peak = highest closing price in the span (a one-day spike doesn't count), on prices adjusted for splits and bonuses. <span class="doubt">Red ⚠</span> = a one-day fall bigger than NSE allows sits inside the span — usually a split, bonus or demerger, so that fall is probably not real.</p>` : ''}
  ${ddOn && !nPk ? `<p class="mut" style="margin:4px 0">Peak prices appear after the next full data refresh (evening).</p>` : ''}
  <p class="mut" style="margin:6px 0 0">Minimum scores (0–100)${sgq('qsc')}. Drag right to tighten. Hover or long-press a name to see how it's scored.</p>
  <div class="scg">${SCORES.map(slider).join('')}</div>
  ${SCF.cap === 'Penny' && typeof PENNYWARN !== 'undefined' ? PENNYWARN : ''}
  <p><b>${rows.length.toLocaleString()}</b> of ${inMk.length.toLocaleString()} stocks match${act.length + nPro + (SCF.dd !== '') ? ` (${act.length + nPro + (SCF.dd !== '')} filter${act.length + nPro + (SCF.dd !== '') > 1 ? 's' : ''})` : ''}.</p>
  <div class="tw"><table class="pt" id="sct"><tr>${th('n', 'Stock')}${ddOn ? th('ddV', `From ${dY}-yr peak` + sgq('ddpk')) : ''}${SCORES.map(([k, l]) => th(k, l)).join('')}${th('pe', 'P/E')}${india ? th('proV', 'Promoter %' + sgq('promoter')) + th('plV', 'Pledge %' + sgq('pledge')) + th('fiiCh', 'FII % (trend)' + sgq('fiitrend')) + th('mos', 'Fair value (vs price)') : ''}</tr>${shown.map(r => { const W = typeof rowDoubts === 'function' ? rowDoubts(r) : {}, bad = scDoubt(W);
    const cell = k => isNum(r[k]) && bad[k] ? `<span class="doubt" title="${esc('Built on doubtful data: ' + bad[k].join('; '))}">${Math.round(r[k])} ⚠</span>` : scCell(r[k]);
    return `<tr data-s="${esc(r.s)}"><td class="nogq" style="white-space:normal">${esc((r.n || r.s).slice(0, 30))}${typeof rowDoubtTag === 'function' ? rowDoubtTag(W) : ''}${r.sv ? ' ' + survTag(r.sv) : ''}<br><small class="mut">${esc(r.s.replace(/\.(NS|BO)$/, ''))}${r.sec ? ' · ' + esc(r.sec) : ''}</small></td>${ddOn ? `<td>${isNum(r.ddV) ? `${r.ddQ ? `<span class="doubt" title="${esc(`The price fell ${-r.ddQ[1]}% in one day on ${r.ddQ[0]} — more than NSE's daily limit allows. Usually a split, bonus or demerger the prices aren't adjusted for, so this fall is probably overstated. Check before relying on it.`)}">−${r.ddV.toFixed(1)}% ⚠</span>` : `<b class="${r.ddV >= 30 ? 'dn' : ''}">−${r.ddV.toFixed(1)}%</b>`}<br><small class="mut">peak ${fmtP(r.pkV, mktOf(r.s) === 'IN' ? 'INR' : 'USD')}${isNum(r.hy) && r.hy < dY - 0.05 ? ` · only ${r.hy} yr of prices` : ''}</small>` : '<span class="mut">–</span>'}</td>` : ''}${SCORES.map(([k]) => `<td>${cell(k)}</td>`).join('')}<td>${W.pe ? `<span class="doubt" title="${esc(W.pe)}">${fx(r.pe)} ⚠</span>` : fx(r.pe)}</td>${india ? `<td>${proCell(r)}</td><td>${plCell(r, plSus)}</td><td>${fiiCell(r)}</td><td>${isNum(r.fvV) ? `${fmtP(r.fvV, 'INR')}<br><small class="${r.mos >= 0 ? 'up' : 'dn'}">${r.mos >= 0 ? Math.round(r.mos) + '% below' : Math.round(-r.mos) + '% above'}</small>${r.strong ? ' 💎' : ''}` : '<span class="mut">–</span>'}</td>` : ''}</tr>`; }).join('')}</table></div>
  <p class="mut" style="font-size:12px"><span class="doubt">Red with ⚠</span>${sgq('doubt')} = built on data that looks inconsistent (unusual P/E or P/B, extreme 1-year return, ROE beyond ±100%, or Yahoo vs exchange price gap). Hover, or open the stock, to see why.</p>
  ${rows.length > shown.length ? `<p style="text-align:center"><button class="btn sec" id="scMore">Show ${Math.min(rows.length - shown.length, 200)} more</button></p>` : ''}
  <details class="how"><summary>How the scores work</summary><div class="mut">${SCORES.map(([, l, why]) => `<p><b>${l}:</b> ${why}</p>`).join('')}<p>Each criterion earns 0 → full points on a straight line between the "poor" and "good" values shown (poor → good). A score is only given when data covers at least 40% of its weight; missing data is left out, never guessed. A stock with no score for a filter you've set is excluded.</p><p>These <b>quick scores</b> use the one-line summary kept for every stock. The full report on a stock's page also uses cash flow, dividends, margin history, technicals and more, so its Buffett / Graham / Fisher / Lynch / composite numbers can differ.</p></div></details>
  <p class="src">Data snapshot ${sumAsOf()}. Colours: <b style="color:#15803d">≥ 65 strong</b> · <b style="color:#a16207">45–64 mixed</b> · <b style="color:#b91c1c">&lt; 45 weak</b>. Educational screen built from fixed rules, not a buy or sell recommendation.</p>`;
  const rerender = () => renderScores(box);
  box.querySelectorAll('[data-smk]').forEach(b => b.onclick = () => { SCF.mk = b.dataset.smk; SCN = 50; scSave(); rerender(); });
  box.querySelectorAll('[data-sp]').forEach(b => b.onclick = () => {
    if (b.dataset.sp === 'reset') SCF = Object.assign({}, SCDEF, { mk: SCF.mk, min: {} });
    else { const p = SCPRESETS[+b.dataset.sp]; SCF.min = Object.fromEntries(Object.entries(p[1]).filter(([, v]) => v > 0)); SCF.sort = p[2];
      Object.assign(SCF, { pro: 0, pl: '', proUp: false, fiiT: '', fv: '', strongOnly: false, dd: '', sm: '', hc: '', peH: '' }, p[3] || {}); if (p[4]) SCF.mk = p[4]; }
    SCN = 50; scSave(); rerender();
  });
  box.querySelectorAll('[data-ss]').forEach(t => t.onclick = () => { const k = t.dataset.ss; SCF.sort = [k, SCF.sort[0] === k ? -SCF.sort[1] : (k === 'n' || k === 'pe' || k === 'plV' ? 1 : -1)]; scSave(); rerender(); });
  box.querySelectorAll('[data-min]').forEach(inp => {
    inp.oninput = () => { const k = inp.dataset.min, v = +inp.value; box.querySelector('#scv-' + k).textContent = v ? '≥ ' + v : 'any'; };
    inp.onchange = () => { const k = inp.dataset.min, v = +inp.value; if (v) SCF.min[k] = v; else delete SCF.min[k]; SCN = 50; scSave(); const y = window.scrollY; rerender().then(() => window.scrollTo(0, y)); };
  });
  const cs = box.querySelector('#sccap'); if (cs) cs.onchange = () => { SCF.cap = cs.value; SCN = 50; scSave(); rerender(); };
  const ss = box.querySelector('#scsec'); ss.onchange = () => { SCF.sec = ss.value; SCN = 50; scSave(); rerender(); };
  const keep = () => { SCN = 50; scSave(); const y = window.scrollY; rerender().then(() => window.scrollTo(0, y)); };
  const sp = box.querySelector('#scpro'); if (sp) sp.onchange = () => { SCF.pro = +sp.value; keep(); };
  const spl = box.querySelector('#scpl'); if (spl) spl.onchange = () => { SCF.pl = spl.value; keep(); };
  const su = box.querySelector('#scup'); if (su) su.onchange = () => { SCF.proUp = su.checked; keep(); };
  const sf = box.querySelector('#scfii'); if (sf) sf.onchange = () => { SCF.fiiT = sf.value; keep(); };
  const sv = box.querySelector('#scfv'); if (sv) sv.onchange = () => { SCF.fv = sv.value; if (sv.value !== '' && SCF.sort[0] !== 'mos') SCF.sort = ['mos', -1]; keep(); };
  const ssm = box.querySelector('#scsm'); if (ssm) ssm.onchange = () => { SCF.sm = ssm.value; keep(); };
  const shc = box.querySelector('#schc'); if (shc) shc.onchange = () => { SCF.hc = shc.value; keep(); };
  const sph = box.querySelector('#scpeh'); if (sph) sph.onchange = () => { SCF.peH = sph.value; if (sph.value && SCF.sort[0] !== 'peP') SCF.sort = ['peP', 1]; keep(); };
  const sdd = box.querySelector('#scdd'); if (sdd) sdd.onchange = () => { SCF.dd = sdd.value; if (sdd.value !== '' && SCF.sort[0] !== 'ddV') SCF.sort = ['ddV', -1]; keep(); };
  const sdy = box.querySelector('#scddy'); if (sdy) sdy.onchange = () => { SCF.ddY = +sdy.value; keep(); };
  const st = box.querySelector('#scstr'); if (st) st.onchange = () => { SCF.strongOnly = st.checked; keep(); };
  const sn = box.querySelector('#scScan'); if (sn) sn.onclick = () => scanDialog();
  const qi = box.querySelector('#scq'); qi.oninput = () => { SCF.q = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => { const pos = qi.selectionStart; scSave(); rerender().then(() => { const n = box.querySelector('#scq'); n.focus(); n.setSelectionRange(pos, pos); }); }, 250); };
  const mb = box.querySelector('#scMore'); if (mb) mb.onclick = () => { SCN += 200; const y = window.scrollY; rerender().then(() => window.scrollTo(0, y)); };
}
