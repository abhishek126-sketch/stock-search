'use strict';
// ===== Fraud / distress checks and each stock's own valuation history (Stage 3 of the analyst review, 7 Dec 2026) =====
// Pure functions of a stock file (data/s/<SYM>.json): used by the stock page (report.js: Valuation, Red flags), the
// nightly value job (scripts/valuegen.js -> value.json, for the Score filter) and the data-health check. Needs isNum / last.
//   Piotroski F-score (0-9)   strength of the latest year vs the one before: profit, cash, leverage, liquidity, dilution,
//                             margin, asset turnover (Piotroski 2000). 8-9 strong, 0-2 weak.
//   Altman Z''-score          bankruptcy risk, the version for emerging markets and non-manufacturers (Altman 1995):
//                             3.25 + 6.56 WC/TA + 3.26 RE/TA + 6.72 EBIT/TA + 1.05 book equity / total liabilities.
//                             Above 5.85 safe, 4.35-5.85 grey zone, below 4.35 distress.
//   Beneish M-score           chance that profits are being inflated (Beneish 1999, 8 ratios). Above -1.78 = looks like
//                             companies later caught manipulating earnings; a prompt to read the accounts, not proof.
// Banks, NBFCs and insurers are left out of all three (their balance sheets don't fit the formulas).
const CK_FIN = d => /financial/i.test(d.sector || '') && /bank|insur|credit|capital markets|mortgage|financial conglomerates|asset management/i.test(d.industry || d.sector || '') || /bank/i.test(d.industry || '');
function ckYears(d) {   // annual figures by year-end: { 'YYYY-MM-DD': { ni, cfo, ta, ... } }, oldest first
  const f = d.fund || {}, Y = {};
  const map = { ni: 'annualNetIncome', cfo: 'annualOperatingCashFlow', ta: 'annualTotalAssets', debt: 'annualTotalDebt', ltd: 'annualLongTermDebt', ca: 'annualCurrentAssets',
    cl: 'annualCurrentLiabilities', sh: 'annualDilutedAverageShares', gp: 'annualGrossProfit', rev: 'annualTotalRevenue', rec: 'annualAccountsReceivable', ppe: 'annualNetPPE',
    dep: 'annualReconciledDepreciation', sga: 'annualSellingGeneralAndAdministration', ebit: 'annualEBIT', re: 'annualRetainedEarnings', tl: 'annualTotalLiabilitiesNetMinorityInterest', eq: 'annualStockholdersEquity' };
  for (const [k, key] of Object.entries(map)) for (const [t, v] of f[key] || []) if (isNum(v)) (Y[t] = Y[t] || {})[k] = v;
  // share count of each year: the source's, else profit ÷ EPS (filed EPS is restated for splits / bonuses)
  const eps = Object.fromEntries(f.annualDilutedEPS || []);
  for (const t in Y) if (!(Y[t].sh > 0) && isNum(Y[t].ni) && Math.abs(eps[t]) >= 0.05 && Y[t].ni / eps[t] > 0) Y[t].sh = Y[t].ni / eps[t];
  return Object.keys(Y).sort().map(t => ({ t, ...Y[t] }));
}
function piotroski(d) {
  if (CK_FIN(d)) return { na: 'not used for banks, NBFCs and insurers' };
  const Y = ckYears(d).filter(y => isNum(y.ta) && y.ta > 0); if (Y.length < 2) return { na: 'needs two years of balance sheets' };
  const a = Y[Y.length - 1], b = Y[Y.length - 2], P = [];
  const t = (name, ok, why) => P.push({ name, ok: ok == null ? null : !!ok, why });
  const roa = y => isNum(y.ni) ? y.ni / y.ta : null, cr = y => isNum(y.ca) && y.cl > 0 ? y.ca / y.cl : null, lev = y => isNum(y.ltd ?? y.debt) ? (y.ltd ?? y.debt) / y.ta : null;
  const gm = y => isNum(y.gp) && y.rev > 0 ? y.gp / y.rev : null, at = y => isNum(y.rev) ? y.rev / y.ta : null;
  const pc = v => (v * 100).toFixed(1) + '%';
  t('Profitable', roa(a) == null ? null : roa(a) > 0, roa(a) == null ? 'no profit figure' : 'return on assets ' + pc(roa(a)));
  t('Cash from operations positive', isNum(a.cfo) ? a.cfo > 0 : null, isNum(a.cfo) ? 'operating cash flow ' + (a.cfo > 0 ? 'positive' : 'negative') : 'not available');
  t('Return on assets rising', roa(a) != null && roa(b) != null ? roa(a) > roa(b) : null, roa(a) != null && roa(b) != null ? `${pc(roa(b))} → ${pc(roa(a))}` : 'not available');
  t('Cash flow above profit', isNum(a.cfo) && isNum(a.ni) ? a.cfo > a.ni : null, 'profits backed by cash, not accounting accruals');
  // a practically debt-free company (long-term debt under 1% of assets) passes: 0.0% → 0.1% is noise, not new borrowing (ITC, 7 Dec 2026)
  t('Debt falling (vs assets)', lev(a) != null && lev(b) != null ? lev(a) <= lev(b) || lev(a) < 0.01 : null, lev(a) != null && lev(b) != null ? `${pc(lev(b))} → ${pc(lev(a))} of assets` : 'not available');
  t('Liquidity improving', cr(a) != null && cr(b) != null ? cr(a) > cr(b) : null, cr(a) != null && cr(b) != null ? `current ratio ${cr(b).toFixed(2)} → ${cr(a).toFixed(2)}` : 'not available');
  t('No new shares issued', a.sh > 0 && b.sh > 0 ? a.sh <= b.sh * 1.01 : null, a.sh > 0 && b.sh > 0 ? `shares ${a.sh > b.sh * 1.01 ? 'up' : 'not up'} ${((a.sh / b.sh - 1) * 100).toFixed(1)}%` : 'share count not available');
  t('Gross margin rising', gm(a) != null && gm(b) != null ? gm(a) > gm(b) : null, gm(a) != null && gm(b) != null ? `${pc(gm(b))} → ${pc(gm(a))}` : 'not available');
  t('Asset turnover rising', at(a) != null && at(b) != null ? at(a) > at(b) : null, at(a) != null && at(b) != null ? `sales ÷ assets ${at(b).toFixed(2)} → ${at(a).toFixed(2)}` : 'not available');
  const n = P.filter(p => p.ok != null).length, s = P.filter(p => p.ok).length;
  if (n < 7) return { na: `only ${n} of the 9 tests have data`, parts: P };
  // scaled to 9 when one or two tests have no data, so scores stay comparable
  const score = Math.round(s / n * 9);
  return { score, raw: s, n, fy: a.t, parts: P, zone: score >= 7 ? 'strong' : score <= 3 ? 'weak' : 'average' };
}
function altmanZ(d) {
  if (CK_FIN(d)) return { na: 'not used for banks, NBFCs and insurers' };
  const Y = ckYears(d), a = Y[Y.length - 1]; if (!a || !(a.ta > 0)) return { na: 'needs a balance sheet' };
  // total liabilities must agree with assets - equity (within 15% of assets; minority interest is the gap), else the
  // source mixed units for this company and the score is not given
  const tl0 = isNum(a.eq) && a.ta - a.eq > 0 ? a.ta - a.eq : null, tl = isNum(a.tl) && a.tl > 0 ? (tl0 && Math.abs(a.tl - tl0) > 0.15 * a.ta ? null : a.tl) : tl0;
  if (isNum(a.tl) && !tl) return { na: 'the source’s liabilities don’t match its balance sheet' };
  if (!isNum(a.ca) || !isNum(a.cl) || !isNum(a.re) || !isNum(a.ebit) || !isNum(a.eq) || !tl) return { na: 'needs working capital, retained earnings, EBIT, equity and liabilities' };
  const x1 = (a.ca - a.cl) / a.ta, x2 = a.re / a.ta, x3 = a.ebit / a.ta, x4 = a.eq / tl;
  const z = 3.25 + 6.56 * x1 + 3.26 * x2 + 6.72 * x3 + 1.05 * x4;
  return { z: Math.round(z * 100) / 100, fy: a.t, x: [x1, x2, x3, x4], zone: z > 5.85 ? 'safe' : z >= 4.35 ? 'grey' : 'distress' };
}
function beneishM(d) {
  if (CK_FIN(d)) return { na: 'not used for banks, NBFCs and insurers' };
  const Y = ckYears(d).filter(y => y.rev > 0 && y.ta > 0); if (Y.length < 2) return { na: 'needs two years of accounts' };
  const a = Y[Y.length - 1], b = Y[Y.length - 2], r = (x, y) => isNum(x) && isNum(y) && y !== 0 && isFinite(x / y) ? x / y : null, used = [];
  const v = (name, val, dflt) => { if (val == null || !isFinite(val) || val <= 0 && name !== 'TATA') return dflt; used.push(name); return val; };
  const DSRI = v('DSRI', r(r(a.rec, a.rev), r(b.rec, b.rev)), 1);
  const GMI = v('GMI', r(r(b.gp, b.rev), r(a.gp, a.rev)), 1);
  const aq = y => isNum(y.ca) && isNum(y.ppe) ? 1 - (y.ca + y.ppe) / y.ta : null;
  const AQI = v('AQI', aq(a) > 0 && aq(b) > 0 ? aq(a) / aq(b) : null, 1);
  const SGI = v('SGI', r(a.rev, b.rev), 1);
  const dr = y => isNum(y.dep) && isNum(y.ppe) && y.dep + y.ppe > 0 ? y.dep / (y.dep + y.ppe) : null;
  const DEPI = v('DEPI', r(dr(b), dr(a)), 1);
  const SGAI = v('SGAI', r(r(a.sga, a.rev), r(b.sga, b.rev)), 1);
  const lv = y => isNum(y.cl) && isNum(y.ltd ?? y.debt) ? (y.cl + (y.ltd ?? y.debt)) / y.ta : null;
  const LVGI = v('LVGI', r(lv(a), lv(b)), 1);
  const TATA = v('TATA', isNum(a.ni) && isNum(a.cfo) ? (a.ni - a.cfo) / a.ta : null, 0);
  if (!['DSRI', 'SGI', 'TATA'].every(k => used.includes(k)) || used.length < 6) return { na: `only ${used.length} of the 8 ratios have data` };
  const m = -4.84 + 0.92 * DSRI + 0.528 * GMI + 0.404 * AQI + 0.892 * SGI + 0.115 * DEPI - 0.172 * SGAI + 4.679 * TATA - 0.327 * LVGI;
  return { m: Math.round(m * 100) / 100, fy: a.t, n: used.length, ratios: { DSRI, GMI, AQI, SGI, DEPI, SGAI, LVGI, TATA }, flag: m > -1.78 };
}
// ---- own valuation history: month-end P/E and P/B over the price history (up to 5 years)
// EPS at a date = the last 4 reported quarters (published ~45 days after the quarter) or else the last full year (~60 days);
// book value = the last year-end equity. Per-share figures on the share count of the time; when that count is far from
// today's (a split / bonus the source didn't restate), today's count is used, as Screener does.
function valHistory(d) {
  const f = d.fund || {}, h = d.hist || [], D = 86400;
  if (h.length < 250) return null;
  const ts = s => Date.parse(s + 'T00:00:00Z') / 1000;
  const curSh = (d.sharesNSE && d.sharesNSE[1]) || (d.profile && d.profile.shares) || null;
  const ni = Object.fromEntries(f.annualNetIncome || []), shA = Object.fromEntries(f.annualDilutedAverageShares || []);
  const fixEps = (t, e) => { if (!curSh || !isNum(ni[t]) || !(Math.abs(e) >= 0.05)) return e; const imp = ni[t] / e; return imp / curSh > 1.5 || imp / curSh < 0.67 ? ni[t] / curSh : e; };
  const q = (f.quarterlyDilutedEPS || []).filter(x => isNum(x[1])).map(x => [ts(x[0]), x[1]]);
  let a = (f.annualDilutedEPS || []).filter(x => isNum(x[1])).map(x => [ts(x[0]), fixEps(x[0], x[1])]);
  if (!a.length && curSh) a = (f.annualNetIncome || []).filter(x => isNum(x[1])).map(x => [ts(x[0]), x[1] / curSh]);   // no EPS filed: profit ÷ today's shares
  const eqA = (f.annualStockholdersEquity || []).filter(x => x[1] > 0).map(x => { const s = shA[x[0]] > 0 && curSh && shA[x[0]] / curSh < 1.5 && shA[x[0]] / curSh > 0.67 ? shA[x[0]] : curSh; return s ? [ts(x[0]), x[1] / s] : null; }).filter(Boolean);
  if (d.eqNSE && curSh) eqA.push([ts(d.eqNSE[0]), d.eqNSE[1] / curSh]);
  eqA.sort((x, y) => x[0] - y[0]);
  const epsAt = t => {
    const qq = q.filter(x => x[0] <= t - 45 * D).slice(-4);
    if (qq.length === 4 && qq[3][0] >= t - 200 * D && qq.every((x, i) => !i || (x[0] - qq[i - 1][0]) / D > 75 && (x[0] - qq[i - 1][0]) / D < 105)) return qq.reduce((s, x) => s + x[1], 0);
    const y = a.filter(x => x[0] <= t - 60 * D).pop(); return y && y[0] >= t - 450 * D ? y[1] : null;
  };
  const bvAt = t => { const y = eqA.filter(x => x[0] <= t - 60 * D).pop(); return y && y[0] >= t - 450 * D ? y[1] : null; };
  const pe = [], pb = [];
  for (let i = 0; i < h.length; i++) {
    const t = h[i][0], m = new Date(t * 1000).toISOString().slice(0, 7), nx = h[i + 1] && new Date(h[i + 1][0] * 1000).toISOString().slice(0, 7);
    if (nx === m) continue;                                        // month-end closes (and the latest close)
    const e = epsAt(t), b = bvAt(t), dt = new Date(t * 1000).toISOString().slice(0, 10);
    if (e > 0 && h[i][1] / e < 500) pe.push([dt, h[i][1] / e]);
    if (b > 0 && h[i][1] / b < 200) pb.push([dt, h[i][1] / b]);
  }
  return { pe, pb };
}
// where today's value sits in its own history: { min, med, max, pct (share of months that were cheaper), from, n }
function histStats(a, cur) {
  if (!a || a.length < 12 || !isNum(cur)) return null;
  const v = a.map(x => x[1]).sort((x, y) => x - y), md = v[Math.floor(v.length / 2)];
  return { min: v[0], med: md, max: v[v.length - 1], pct: Math.round(v.filter(x => x < cur).length / v.length * 100), from: a[0][0], n: a.length };
}
if (typeof module !== 'undefined') module.exports = { piotroski, altmanZ, beneishM, valHistory, histStats };

// ===== #health page: the nightly data-health check (scripts/health.js -> data/health.json), Stage 3, 7 Dec 2026 =====
async function showHealth() {
  if (typeof document === 'undefined') return;
  const v = $('#view'); $('#home').hidden = true; v.hidden = false; CUR = null; if (typeof updFav === 'function') updFav();
  v.innerHTML = '<div class="card"><p class="mut">Loading the data-health check…</p></div>';
  let H = null; try { H = await getJSON(DATA + 'health.json'); } catch { }
  const sevC = { high: ['#b91c1c', '#fee2e2', 'Check first'], mid: ['#a16207', '#fef9c3', 'Worth a look'], low: ['#475569', '#f1f5f9', 'Minor'] };
  const sym = s => `<a href="#${encodeURIComponent(s)}">${esc(s.replace(/\.(NS|BO)$/, ''))}</a>${s.endsWith('.BO') ? ' <small class="mut">BSE</small>' : ''}`;
  const body = !H ? '<p class="mut">The first data-health check appears after tonight\'s data refresh.</p>' : `
    <p class="mut" style="margin:2px 0 10px">Checked ${H.n.toLocaleString('en-IN')} Indian stocks on ${new Date(H.built * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. Nothing here has been changed — it only lists figures that look wrong, so you can double-check them on the exchange website before relying on them.</p>
    ${(H.jobs || []).length ? `<div style="border-left:4px solid #a16207;padding:6px 10px;margin:0 0 10px;background:var(--soft,#f8fafc)"><b>Data jobs</b>${H.jobs.map(([s, t]) => `<div style="color:${sevC[s][0]}">• ${esc(t)}</div>`).join('')}</div>` : ''}
    ${H.checks.length ? H.checks.map(c => `<details class="how" ${c.sev === 'high' ? 'open' : ''} style="margin:6px 0"><summary><span class="tag" style="background:${sevC[c.sev][1]};color:${sevC[c.sev][0]};font-weight:700">${sevC[c.sev][2]}</span> <b>${esc(c.title)}</b> — ${c.n} stock${c.n === 1 ? '' : 's'}</summary>
      <p class="mut" style="font-size:13px;margin:4px 0">${esc(c.why)}</p>
      <div class="tw"><table class="pt" style="font-size:13px"><tr><th style="text-align:left">Stock</th><th style="text-align:left">What looks wrong</th></tr>${c.s.map(([s, d]) => `<tr><td style="text-align:left">${sym(s)}</td><td style="text-align:left">${esc(d)}</td></tr>`).join('')}</table></div>
      ${c.n > c.s.length ? `<p class="mut" style="font-size:12px">…and ${c.n - c.s.length} more.</p>` : ''}</details>`).join('') : '<p class="up"><b>✔ No suspicious figures found.</b></p>'}`;
  v.innerHTML = `<div class="card nogq"><a href="#" id="hback" class="mut">← Back</a><h2 style="margin-top:6px">🩺 Data health${typeof gq === 'function' ? gq('datahealth') : ''}</h2>${body}
    <p class="src">Built every evening by the app's own checks on its own data (exchange filings and Yahoo Finance).</p></div>`;
  $('#hback').onclick = e => { e.preventDefault(); history.length > 1 ? history.back() : goHome(); };
  window.scrollTo(0, 0);
}
