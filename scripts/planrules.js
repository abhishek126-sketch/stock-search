'use strict';
// ===== 🧭 Daily plan: the user's swing-trading framework as code =====
// Used by scripts/plan.js (every evening, after the official closes) and scripts/planstats.js (weekly history check).
// Educational and rule-based: fixed technical rules on official closing prices, not advice.
//
// Framework (from the user, 11 Nov 2026): trend > risk management > entry > profit; cash is a valid position.
//   Market regime  A Strong Bull 100% · B Bull 75% · C Neutral 50% · D Weak 25% · E Bear 0–10% maximum exposure.
//   Positions      capital < ₹50k → 3 · ₹50k–2L → 5 · ₹2L–10L → 8 · above → 10.
//   Reject         20 EMA < 50 EMA · price < 50 EMA · price < 200 EMA · weak relative strength · poor liquidity ·
//                  abnormal volatility · recent parabolic move · reward:risk < 1:2 · penny · pump-and-dump (+ surveillance).
//   Buy            trend grade A+ or A and a setup score above 75; risk 1% of capital per trade, 5% in total.

const RULES = {
  minTurnover: 1e8,     // ₹10 Cr average daily turnover (50 sessions)
  minMcap: 1e10,        // ₹1,000 Cr market cap
  minPrice: 50,
  maxAtrPct: 4,         // average daily range (ATR14) above 4% of the price = abnormal volatility (stops would hit the 8% cap)
  maxRun20: 25,         // parabolic: up more than 25% in 20 sessions …
  maxExt20: 12,         // … or more than 12% above the 20 EMA …
  maxRsi: 78,           // … or RSI above 78
  minRs: 70,            // relative-strength percentile (the app's RS)
  pumpVr: 5, pumpR5: 20,// volume > 5× average with +20% in 5 sessions
  minRR: 2,
  buyGrades: ['A+', 'A'], minSetupScore: 75,
  stopMinAtr: 1, stopMaxAtr: 2.5, stopMaxPct: 8,
  minCloseLoc: 75,      // signal-day candle: buy only if it closed at least this % up the day's range (null = off).
                        // On since 13 Nov 2026: full history test (869 stocks, Groww costs) ₹1L −2.4% → +10.8% a year,
                        // −0.02R → +0.21R per trade, held in 2023-24 and 2025-26; a ≥50% line did not help.
  maxUpperWick: null,   // … and its upper wick is at most this % of the range (null = off)
  // ---- candidates from the strategy audit (14 Nov 2026), each off (null / false) until the history test shows it helps ----
  // Full history test, 995 stocks, Jan 2023 – Nov 2026, Groww costs, CAGR at ₹1L / ₹5L: today's rules 10.8% / 14.2%.
  // Each switched on alone: 50 EMA rising 8.7 / 13.2 · 200 EMA rising 10.8 / 14.2 (no effect) · ≥1.3× 52w low 11.3 / 10.1 ·
  // ≥0.75× 52w high 10.3 / 14.2 · whole Minervini template 10.4 / 8.9 · max 10% over 20 EMA 10.7 / 14.2 · max 8% 7.6 / 10.1 ·
  // breakout volume 1.5× 10.4 / 12.0 · pullback volume dry-up 0.85× 8.0 / 7.1 · above 20-day VWAP 7.1 / 11.0 ·
  // setup score > 80 in weak markets 10.2 / 12.4 · green candle 4.6 / 9.7 · stop cap 7% (stopMaxPct) 7.6 / 12.1. None kept.
  needE50Up: false,     // Minervini template: 50 EMA higher than 20 sessions ago
  needE200Up: false,    // … and the 200 EMA higher than 20 sessions ago (not rolling over into Stage 3)
  minOverLow52: null,   // price at least this many times the 52-week low (Minervini: 1.30)
  minOfHigh52: null,    // price at least this share of the 52-week high (Minervini: 0.75)
  boVol: 1.3,           // breakout day volume vs its 50-day average (audit asked 1.4–1.5)
  pbVolDry: null,       // pullback: average volume of the last 5 sessions at most this × the 50-day average (audit: 0.85)
  needVwap20: false,    // close above the 20-session volume-weighted average price
  weakRegimeScore: null,// in a market scored below 65 (Neutral or worse) the setup score must exceed this (audit: 80)
  needGreen: false,     // signal day closes above its open
  // ---- audit of 23 Nov 2026 ----
  earnDays: 14,         // results due within this many calendar days (~10 sessions): no buy — trades are held ~14 sessions and a
                        // results gap jumps straight past a stop-loss. Was only a warning. Dates are Yahoo's (often estimates);
                        // past dates aren't kept, so the history test can't measure this rule. null = warning only.
  rankBy: 'rs',         // order of the buy list (who gets the limited slots): 'rs' = relative strength, 'conf' = confidence score.
                        // History tests (17 and 23 Nov 2026): no link between the score and results (75+ did no better than
                        // 60–74), so the unproven score no longer decides. Ranking by RS tested the same (₹1L 12.8% vs 13.2% a
                        // year by confidence, 23 Nov) - chosen because relative strength is the best-documented factor of the lot.
};
// buy-list order: strongest relative strength first, then the confidence score
const byRank = (a, b) => RULES.rankBy === 'conf' ? (b.conf - a.conf) : ((b.rs ?? -1) - (a.rs ?? -1)) || (b.conf - a.conf);
// neutral industry position for industries too small to rank: the middle of the table (trend grade +5, setup sector points 5 of 10)
const NEUTRAL_IND = { rank: 50, of: 100 };
const REGIMES = { A:['Strong Bull', 100], B: ['Bull', 75], C: ['Neutral', 50], D: ['Weak', 25], E: ['Bear', 10] };
const maxPositions = cap => cap < 50000 ? 3 : cap <= 200000 ? 5 : cap <= 1000000 ? 8 : 10;

const I = require('../indicators.js');
const emaS = I.emaSeries, rsiS = I.rsiSeries, atrW = I.atr;
const r2 = v => Math.round(v * 100) / 100;
const tickUp = v => Math.ceil(v / 0.05 - 1e-9) * 0.05, tickDn = v => Math.floor(v / 0.05 + 1e-9) * 0.05;
const tk = v => r2(Math.round(v / 0.05) * 0.05);
const inrS = v => '₹' + Number(tk(v)).toLocaleString('en-IN', { maximumFractionDigits: 2 });   // ₹1,288.8 (Indian grouping) in the plan's own text
const ret = (a, n) => a.length > n && a[a.length - 1 - n] > 0 ? a[a.length - 1] / a[a.length - 1 - n] - 1 : null;
const pc1 = v => (v * 100).toFixed(1);
// higher highs AND higher lows: last two 3-bar pivots on closes over ~60 sessions
function hhhl(c) { const W = c.slice(-62), P = []; for (let i = 3; i < W.length - 3; i++) { const s = W.slice(i - 3, i + 4); if (W[i] === Math.max(...s)) P.push(['H', W[i]]); if (W[i] === Math.min(...s)) P.push(['L', W[i]]); }
  const h = P.filter(x => x[0] === 'H').slice(-2), l = P.filter(x => x[0] === 'L').slice(-2); return h.length === 2 && l.length === 2 && h[1][1] > h[0][1] && l[1][1] > l[0][1]; }

// ---------- market regime ----------
// idx: { c: closes (≥ 210), hi52 } for Nifty 50 · breadth: { above50 (0-1) } · vix: { v, v5ago }
function classifyMarket(idx, breadth, vix) {
  const c = idx.c, n = c.length - 1, p = c[n], e20 = emaS(c, 20), e50 = emaS(c, 50), e200 = emaS(c, 200), R = rsiS(c);
  const s = { close: p, e20: e20[n], e50: e50[n], e200: e200[n], e200up: e200[n] > e200[n - 20], rsi: R[n], ext20: p / e20[n] - 1, offHi: idx.hi52 ? p / idx.hi52 - 1 : null };
  let sc = 0; const why = [];
  const pt = (ok, v, yes, no) => { if (ok) { sc += v; if (yes) why.push(['+', yes]); } else if (no) why.push(['−', no]); };
  pt(p > s.e200, 20, 'Nifty is above its 200 EMA', 'Nifty is below its 200 EMA');
  pt(s.e200up, 15, 'the 200 EMA is rising', 'the 200 EMA is still falling');
  pt(s.e50 > s.e200, 15, 'the 50 EMA is above the 200 EMA', 'the 50 EMA is still below the 200 EMA');
  pt(p > s.e50, 10, null, 'Nifty is below its 50 EMA');
  pt(s.e20 > s.e50, 10, null, 'the 20 EMA is below the 50 EMA');
  const b = breadth && breadth.above50;
  if (b != null) { if (b > 0.65) { sc += 15; why.push(['+', `broad participation: ${Math.round(b * 100)}% of liquid stocks above their 50 EMA`]); } else if (b >= 0.5) { sc += 8; why.push(['~', `only ${Math.round(b * 100)}% of liquid stocks are above their 50 EMA`]); } else if (b < 0.4) { sc -= 10; why.push(['−', `weak breadth: ${Math.round(b * 100)}% of liquid stocks above their 50 EMA`]); } else why.push(['~', `${Math.round(b * 100)}% of liquid stocks above their 50 EMA`]); }
  if (vix && vix.v) { const v = vix.v; sc += v < 14 ? 10 : v < 18 ? 5 : v < 22 ? 0 : -10; why.push([v < 18 ? '+' : v < 22 ? '~' : '−', `India VIX ${v.toFixed(1)}${v < 14 ? ' (calm)' : v < 18 ? ' (normal)' : v < 22 ? ' (nervous)' : ' (fearful)'}`]);
    if (vix.v5ago && v > vix.v5ago * 1.08 && p > c[n - 5]) { sc -= 5; why.push(['−', `VIX is rising with the market (${vix.v5ago.toFixed(1)} → ${v.toFixed(1)} in 5 sessions) — options traders expect bigger swings`]); } }
  if (s.rsi > 78 || s.ext20 > 0.05) { sc -= 5; why.push(['−', `Nifty is stretched: ${pc1(s.ext20)}% above its 20 EMA, RSI ${Math.round(s.rsi)} — chasing here has poor odds`]); }
  if (s.offHi != null && s.offHi > -0.05) { sc += 5; why.push(['+', `Nifty is within ${pc1(-s.offHi)}% of its 52-week high`]); }
  sc = Math.max(0, Math.min(100, sc));
  let cls = sc >= 80 ? 'A' : sc >= 65 ? 'B' : sc >= 45 ? 'C' : sc >= 30 ? 'D' : 'E';
  if (p < s.e200 && s.e50 < s.e200 && cls < 'D') { cls = 'D'; why.push(['−', 'capped at Weak: price and the 50 EMA are both below the 200 EMA']); }
  const edges = [80, 65, 45, 30], dist = Math.min(...edges.map(e => Math.abs(sc - e)));
  const conf = Math.round(Math.min(90, 50 + dist * 3));
  // when would the 50 EMA cross the 200 EMA if Nifty stays where it is?
  let crossIn = null; if (s.e50 < s.e200 && p > s.e200) { let a = s.e50, z = s.e200; for (let k = 1; k <= 60; k++) { a = p * 2 / 51 + a * 49 / 51; z = p * 2 / 201 + z * 199 / 201; if (a > z) { crossIn = k; break; } } }
  return { cls, label: REGIMES[cls][0], exposure: REGIMES[cls][1], score: sc, conf, why, nifty: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === 'number' ? r2(v) : v])), crossIn };
}

// ---------- one stock ----------
// d: app's s/<SYM>.json · row: summary row · x: x/<SYM>.json or null · ctx: { niftyR3m, ind: {rank, of}, stats, regimeScore, now }
function evaluate(d, row, x, ctx) {
  const hist = d.hist || [], c = hist.map(h => h[1]); let b = (d.ohlc || []).slice();
  if (c.length < 260 || b.length < 60) return null;
  const last = hist[hist.length - 1];
  if (b[b.length - 1][0] < last[0] - 43200) b.push([last[0], last[1], last[1], last[1], last[1], 0]);   // official close newer than the bars
  const n = c.length - 1, p = c[n], bar = b[b.length - 1], [, o, hh, ll, , v] = bar, h = Math.max(hh, p), l = Math.min(ll, p);
  const E20 = emaS(c, 20), E50 = emaS(c, 50), E200 = emaS(c, 200), RS = rsiS(c);
  const e20 = E20[n], e50 = E50[n], e200 = E200[n], rsi = RS[n];
  const vb = b.slice(-51, -1).map(x => x[5]).filter(x => x > 0), v50 = vb.length >= 20 ? vb.reduce((s, x) => s + x, 0) / vb.length : null;
  const v5 = b.slice(-6, -1).reduce((s, x) => s + x[5], 0) / 5, vr = v50 && v ? v / v50 : null, tov = v50 ? v50 * p : 0;
  const atr = atrW(b), atrp = atr / p * 100;
  const H = b.map(x => x[2]), L = b.map(x => x[3]);
  const hi20 = Math.max(...H.slice(-21, -1)), lo5 = Math.min(...L.slice(-5)), lo10 = Math.min(...L.slice(-10));
  const base = b.slice(-16, -1), bHi = Math.max(...base.map(x => x[2])), bLo = Math.min(...base.map(x => x[3])), bRng = (bHi / bLo - 1) * 100;
  const hi52 = Math.max(...c.slice(-250), ...(Array.isArray(d.hl52) && d.hl52[0] > 0 ? [d.hl52[0]] : []));
  const r20 = ret(c, 20) * 100, r5 = ret(c, 5) * 100, r3m = ret(c, 63), ext20 = (p / e20 - 1) * 100, closeLoc = (p - l) / Math.max(h - l, 1e-9);
  const rs = row.rs, mcap = row.mcap || 0, sym = row.s.replace(/\.NS$/, '');
  const ws = I.weinstein ? I.weinstein(hist) : null;
  const wStage = ws ? ws.stage : null;
  const wNote = ws ? ws.note : '';
  const band = (ctx && ctx.bands && (ctx.bands[sym] || ctx.bands[row.s])) || (row && (row.band ?? row.b)) || null;
  const uc = band ? r2(p * (1 + band / 100)) : null;
  const S = { s: row.s, n: row.n, cap: row.cap, sec: row.sec || d.sector || '', ind: row.ind || d.industry || '', p: r2(p), chg: r2((p / c[n - 1] - 1) * 100),
    e20: tk(e20), e50: tk(e50), e200: tk(e200), rsi: Math.round(rsi), atr: r2(atr), atrp: r2(atrp), rs, vr: vr && r2(vr), tovCr: Math.round(tov / 1e7), mcapCr: Math.round(mcap / 1e7),
    hi52: r2(hi52), offHi: r2((p / hi52 - 1) * 100), r1m: r2(ret(c, 21) * 100), r3m: r2(r3m * 100), ext20: r2(ext20), pe: row.pe && r2(row.pe), roce: row.roce, pp: row.pp, dp: row.dp, dpA: row.dpA,
    cdl: I.candle(bar, p), wStage, wNote, band, uc, ban: row.ban || null, fno: row.band === 0 };   // shape of the signal-day candle (close location, body, wicks) — shown, and measured in the history test
  // ---- 1. hard rejects (the framework's list, plus exchange surveillance) ----
  const why = [], code = [];
  const rej = (k, t) => { code.push(k); why.push(t); };
  if (e20 < e50) rej('e20', '20 EMA below 50 EMA');
  if (p < e50) rej('p50', 'price below the 50 EMA');
  if (p < e200) rej('p200', 'price below the 200 EMA');
  if (!(rs >= RULES.minRs) || r3m < ctx.niftyR3m) rej('rs', `weak relative strength (RS ${rs ?? '–'}; 3 months ${pc1(r3m)}% vs Nifty ${pc1(ctx.niftyR3m)}%)`);
  if (tov < RULES.minTurnover) rej('liq', `poor liquidity (₹${(tov / 1e7).toFixed(1)} Cr a day; needs ₹${RULES.minTurnover / 1e7} Cr)`);
  if (atrp > RULES.maxAtrPct) rej('vol', `abnormal volatility (moves ${atrp.toFixed(1)}% a day on average; limit ${RULES.maxAtrPct}%)`);
  if (r20 > RULES.maxRun20 || ext20 > RULES.maxExt20 || rsi > RULES.maxRsi) rej('para', `parabolic / extended (+${r20.toFixed(0)}% in 20 sessions, ${ext20.toFixed(0)}% above the 20 EMA, RSI ${Math.round(rsi)})`);
  if (p < RULES.minPrice || mcap < RULES.minMcap || row.pn) rej('penny', 'penny / micro-cap characteristics');
  if (vr > RULES.pumpVr && r5 > RULES.pumpR5) rej('pump', `pump-and-dump pattern (volume ${vr.toFixed(1)}× normal with +${r5.toFixed(0)}% in 5 sessions)`);
  const sv = (x && x.surv) || row.sv; if (sv) rej('surv', `under exchange surveillance (${sv})`);
  if (row.pp > 50) rej('pledge', `promoters have pledged ${row.pp}% of their shares — a forced sale can crash the price`);
  // strategy-audit candidates (off unless switched on in RULES)
  const lo52 = Math.min(...c.slice(-250), ...(Array.isArray(d.hl52) && d.hl52[1] > 0 ? [d.hl52[1]] : []));
  const tmpl = [];
  if (RULES.needE50Up && !(e50 > E50[n - 20])) tmpl.push('50 EMA not rising');
  if (RULES.needE200Up && !(e200 > E200[n - 20])) tmpl.push('200 EMA not rising');
  if (RULES.minOverLow52 && !(p >= RULES.minOverLow52 * lo52)) tmpl.push(`only ${pc1(p / lo52 - 1)}% above the 52-week low`);
  if (RULES.minOfHigh52 && !(p >= RULES.minOfHigh52 * hi52)) tmpl.push(`${pc1(1 - p / hi52)}% below the 52-week high`);
  if (tmpl.length) rej('tmpl', 'trend template: ' + tmpl.join(', '));
  if (RULES.needVwap20) { const w = b.slice(-20), vs = w.reduce((s, x) => s + x[5], 0), vw = vs > 0 ? w.reduce((s, x) => s + (x[2] + x[3] + x[4]) / 3 * x[5], 0) / vs : null;
    if (vw && p < vw) rej('vwap', `below its 20-session VWAP ${inrS(vw)} — recent buyers are on average at a loss`); }
  // ---- warnings (shown, lower the confidence) ----
  const warn = [];
  const ed = ((d.profile && d.profile.earnDates) || []).find(t => t > ctx.now - 86400 && t < ctx.now + Math.max(7, RULES.earnDays || 0) * 86400);
  const edS = ed ? new Date((ed + 19800) * 1000).toISOString().slice(0, 10) : null;
  if (ed) warn.push(`results due ${edS} — the price can gap either way`);
  const earnBlock = !!(ed && RULES.earnDays);
  if (row.caN && row.caN[0] <= new Date((ctx.now + 7 * 86400 + 19800) * 1000).toISOString().slice(0, 10)) warn.push(`ex-date ${row.caN[0]}: ${row.caN[1]}`);
  if (row.pp > 20) warn.push(`promoters have pledged ${row.pp}% of their shares`); else if (row.pp > 5) warn.push(`promoter pledge ${row.pp}%`);
  const aud = x && (x.ann || []).find(a => (a.g || []).includes('auditor') && Date.parse(a.d) > (ctx.now - 120 * 86400) * 1000);
  if (aud) warn.push(`auditor change filed ${aud.d}`);
  if (row.pe > 150) warn.push(`very expensive: P/E ${Math.round(row.pe)}`);
  // F&O ban (NSE fo_secban.csv via nsedaily.js): futures & options open interest above 95% of the market-wide limit - heavy
  // leveraged positioning, which tends to unwind in sharp moves (Stage 3, 7 Dec 2026)
  if (row.ban) warn.push(`in the F&O ban for ${row.ban}: derivatives open interest is above 95% of the limit, so sharp moves are likely while it unwinds`);
  // fundamental notes from the strategy audit: shown, but they don't lower the confidence (past fundamentals aren't kept,
  // so the history test can't measure them)
  const nWarn = warn.length;
  if (row.oiP > 0.2) warn.push(`${Math.round(row.oiP * 100)}% of last year's profit before tax was other income, not the business`);
  if (row.cfoE != null && row.cfoE < 0.5) warn.push(`weak cash conversion: operating cash flow only ${Math.round(row.cfoE * 100)}% of EBITDA (3 years)`);
  if (row.proCh <= -3) warn.push(`promoters cut their stake by ${(-row.proCh).toFixed(1)} pts in a year`);
  if (row.instQ <= -2) warn.push(`FIIs + DIIs sold ${(-row.instQ).toFixed(1)} pts of the company last quarter`);
  if (code.length) return { ...S, pass: false, code, why, warn };

  // ---- 2. trend grade ----
  let ts = 0; const tn = [];
  if (p > e20 && e20 > e50 && e50 > e200) { ts += 25; tn.push('averages stacked: price > 20 > 50 > 200 EMA'); } else if (e20 > e50 && e50 > e200) { ts += 18; tn.push('averages stacked; price dipped under the 20 EMA'); } else { ts += 8; tn.push('20 EMA above 50 EMA, but the 50 EMA is still under the 200 EMA'); }
  if (e200 > E200[n - 20]) { ts += 10; tn.push('200 EMA rising'); } else tn.push('200 EMA flat/falling');
  if (e50 > E50[n - 10]) { ts += 10; tn.push('50 EMA rising'); }
  const hl = hhhl(c); if (hl) { ts += 15; tn.push('higher highs and higher lows'); }
  if (wStage === 2) { ts += 3; tn.push('Weinstein Stage 2 (weekly uptrend)'); } else if (wStage === 4) { ts -= 5; tn.push('Weinstein Stage 4 (weekly downtrend)'); }
  ts += rs >= 85 ? 15 : rs >= 75 ? 10 : 5; tn.push(`relative strength ${rs} (beats ${rs}% of stocks)`);
  const offHi = p / hi52 - 1; if (offHi > -0.05) { ts += 10; tn.push('within 5% of the 52-week high'); } else if (offHi > -0.12) ts += 6;
  if (rsi >= 50 && rsi <= 72) ts += 5;
  if (ext20 > 5) { ts -= Math.min(10, Math.round((ext20 - 5) * 2)); tn.push(`extended ${ext20.toFixed(1)}% above 20 EMA`); }
  // industry strength: industries with fewer than 6 liquid stocks are not ranked (plan.js), so they get the neutral middle
  const ir = ctx.ind || NEUTRAL_IND;
  if (ir.rank <= ir.of / 3) { ts += 10; tn.push(`strong industry (#${ir.rank} of ${ir.of})`); } else if (ir.rank <= ir.of * 2 / 3) ts += 5;
  const grade = ts >= 85 ? 'A+' : ts >= 75 ? 'A' : ts >= 60 ? 'B' : ts >= 45 ? 'C' : 'D';

  // ---- 3. setup ----
  let setup = 'none', ss = 0, det = {}, sw = [];
  const isBO = p >= hi20 && bRng <= 14 && vr >= RULES.boVol;
  const isPB = ext20 > -3.5 && ext20 < 2.5 && e20 > e50 && rsi >= 40 && rsi <= 60 && hi20 / p - 1 > 0.03 && (RULES.pbVolDry == null || (v50 && v5 <= RULES.pbVolDry * v50));
  const isTC = !isBO && hl && ext20 >= 0 && ext20 <= 8 && rsi >= 55 && rsi <= 70;
  const crossAgo = (() => { for (let k = 1; k <= 15; k++) if (E20[n - k] <= E50[n - k]) return k; return null; })();
  if (isBO) {
    setup = 'breakout';
    det = { cons: bRng <= 6 ? 25 : bRng <= 9 ? 19 : bRng <= 12 ? 12 : 6, res: Math.max(...H.slice(-31, -1)) <= hi20 * 1.015 ? 15 : 8,
      cand: closeLoc >= 0.75 && p > o ? 15 : closeLoc >= 0.6 ? 10 : 4, vol: vr >= 2 ? 20 : vr >= 1.5 ? 14 : 8, rs: rs >= 90 ? 15 : rs >= 80 ? 11 : 7, sec: Math.round(10 * (1 - (ir.rank - 1) / ir.of)) };
    sw = [`closed above the 20-session high ${inrS(hi20)} after a ${bRng.toFixed(1)}% base`, `volume ${vr.toFixed(1)}× its 50-day average`];
  } else if (isPB) {
    setup = 'pullback';
    det = { d20: Math.abs(ext20) <= 1.5 ? 20 : 13, d50: p / e50 - 1 <= 0.06 ? 10 : 5, rsi: rsi >= 42 && rsi <= 55 ? 15 : 9, vc: v5 < 0.8 * v50 ? 15 : v5 < v50 ? 9 : 3,
      cand: p > o && closeLoc >= 0.6 ? 15 : closeLoc >= 0.5 ? 7 : 0, sup: lo10 >= e50 ? 10 : 6, tq: Math.round(ts / 100 * 15) };
    sw = [`back at the 20 EMA (${ext20 >= 0 ? '+' : ''}${ext20.toFixed(1)}%), RSI ${Math.round(rsi)}`, v5 < 0.8 * v50 ? 'volume dried up on the dip — sellers are tired' : 'volume on the dip is not much lighter than normal'];
  } else if (isTC) {
    setup = 'continuation';
    det = { al: p > e20 && e20 > e50 && e50 > e200 ? 30 : 15, hh: 25, vs: vr >= 1 && p > o ? 20 : v5 >= v50 ? 12 : 6, mq: rsi >= 58 && rsi <= 68 ? 25 : 15 };
    sw = [`orderly uptrend ${ext20.toFixed(1)}% above the 20 EMA, RSI ${Math.round(rsi)}`];
  } else if (crossAgo && p > e200 && e50 > E50[n - 5]) {
    setup = 'early';
    det = { cross: crossAgo <= 5 ? 25 : 15, rs: rs >= 85 ? 20 : 12, vol: vr >= 1.5 ? 15 : 6, base: e50 <= e200 * 1.02 ? 10 : 5 };
    sw = [`20 EMA crossed above the 50 EMA ${crossAgo} session${crossAgo === 1 ? '' : 's'} ago`];
  }
  ss = Object.values(det).reduce((s, x) => s + x, 0);

  // ---- 4. entry / stop / targets ----
  let plan = null, rrWhy = null;
  if (setup !== 'none') {
    let E = tickUp(h * 1.002 + 0.05), SLs;
    if (setup === 'breakout') SLs = Math.min(l, hi20) - 0.25 * atr;
    else if (setup === 'pullback') SLs = lo10 - 0.25 * atr;
    else SLs = lo5 - 0.25 * atr;
    const fixSL = (E, sl) => { const mx = Math.min(RULES.stopMaxAtr * atr, RULES.stopMaxPct / 100 * E); if (E - sl < RULES.stopMinAtr * atr) sl = E - RULES.stopMinAtr * atr; if (E - sl > mx) sl = E - mx; return tickDn(sl); };
    let SL = fixSL(E, SLs), R = E - SL, moved = false;
    // 52-week high just above the trigger (within 2%): the trade is a break to a new high, so the trigger moves above it.
    // Further away but closer than 2R: not enough room — wait for a close above it.
    if (hi52 > E && hi52 - E < R && hi52 <= E * 1.02) { E = tickUp(hi52 * 1.0015 + 0.05); SL = fixSL(E, SLs); R = E - SL; moved = true; }
    const room = hi52 > E * 1.003 ? (hi52 - E) / R : null;
    if (room !== null && room < RULES.minRR) rrWhy = `reward to the 52-week high ${inrS(hi52)} is only ${room.toFixed(1)}R (needs ${RULES.minRR}R)`;
    const st = (ctx.stats && ctx.stats[setup]) || null;
    const T = k => r2(tickDn(E + k * R));
    plan = { E: r2(E), SL: r2(SL), R: r2(R), Rpct: r2(R / E * 100), moved, T1: T(2), T2: T(3), T3: T(4), T4: T(6), be: T(1), room: room && r2(room), adv: v50 ? Math.round(v50) : null,
      ent: { aggr: r2(p), norm: r2(E), cons: setup === 'breakout' ? r2(tickUp(hi20 * 1.005)) : r2(tickUp(Math.max(E, e20 * 1.01))),
        ideal: setup === 'breakout' ? [tk(hi20), tk(hi20 * 1.01)] : [tk(e20 * 0.995), tk(e20 * 1.012)] },
      stops: { tech: r2(tickDn(E - 1.5 * atr)), struct: r2(SL), cons: r2(tickDn((setup === 'continuation' ? e20 : e50) - 0.5 * atr)) },
      inval: setup === 'breakout' ? `a daily close back below ${inrS(hi20 - 0.5 * atr)} — the breakout failed and price is back inside the old range`
        : setup === 'pullback' ? `a daily close below ${inrS(Math.min(lo10, e50))} — the swing low / 50 EMA support broke`
        : setup === 'continuation' ? `a daily close below ${inrS(Math.min(lo5, e20))} — the last 5 sessions' low / 20 EMA broke`
        : `the 20 EMA falling back under the 50 EMA (${inrS(e50)})`,
      prob: st ? { T1: st.p2, T2: st.p3, T3: st.p4, T4: st.p6, lose: st.lose, days: st.days, n: st.n, avgR: st.avgR } : null };
    if (band) {
      const ucRoom = plan.R > 0 ? r2((uc - plan.E) / plan.R) : null;
      plan.band = band; plan.uc = uc; plan.ucRoom = ucRoom; plan.lc = r2(p * (1 - band / 100));
      if (ucRoom !== null && ucRoom < 1.5) warn.push(`only ${ucRoom.toFixed(1)}R headroom to upper circuit (+${band}% at ${inrS(uc)})`);
      // lower circuit (Stage 3): in a 2% / 5% band a bad day can lock the stock at its lower limit with no buyers, so the stop-loss
      // doesn't fill; with a wider band, a stop further away than one day's limit can need two or more locked sessions
      if (band <= 5) warn.push(`±${band}% price band: a bad day can freeze it at the lower circuit (${inrS(plan.lc)}) with no buyers — the stop-loss may not fill and you could be stuck for days`);
      else if (plan.Rpct > band) warn.push(`the stop-loss is ${plan.Rpct.toFixed(1)}% below the entry, more than one day's ${band}% limit — a fall to it can take 2+ sessions locked at the lower circuit`);
    }
  }
  // ---- 5. confidence (rule-based, 0-100) ----
  const p2 = plan && plan.prob ? plan.prob.T1 : 0.37;
  // wide stops (over 5% of the price) cost 3 points per extra %: same rupee risk, but the stock needs a bigger move
  const wide = plan ? Math.max(0, plan.Rpct - 5) * 3 : 0;
  const wBonus = wStage === 2 ? 3 : wStage === 4 ? -5 : 0;
  const conf = Math.max(0, Math.min(100, Math.round(0.3 * ts + 0.3 * ss + 0.25 * (ctx.regimeScore ?? 50) + 15 * Math.min(1, p2 / 0.45) - 5 * warn.length - wide - (rrWhy ? 20 : 0) + wBonus)));
  const minSS = RULES.weakRegimeScore != null && (ctx.regimeScore ?? 100) < 65 ? Math.max(RULES.minSetupScore, RULES.weakRegimeScore) : RULES.minSetupScore;
  const ok0 = RULES.buyGrades.includes(grade) && ['breakout', 'pullback', 'continuation'].includes(setup) && ss > minSS && !rrWhy && (!RULES.needGreen || p > o);
  const candleOk = (RULES.minCloseLoc == null || (S.cdl && S.cdl.cl >= RULES.minCloseLoc)) && (RULES.maxUpperWick == null || (S.cdl && S.cdl.uw <= RULES.maxUpperWick));
  const buy = ok0 && candleOk && !earnBlock;
  // what to wait for (watchlist)
  let wait = '';
  if (!buy) wait = ok0 && candleOk && earnBlock ? `results due ${edS} — wait until after the results: a results-day gap can jump straight past the stop-loss`
    : ok0 && !candleOk ? `passes every other rule, but the day closed ${S.cdl ? `at ${S.cdl.cl}% of its range` : 'without a range'}${RULES.maxUpperWick != null && S.cdl && S.cdl.uw > RULES.maxUpperWick ? ` with a ${S.cdl.uw}% upper wick` : ''} — wait for a day that closes in the top quarter (≥ ${RULES.minCloseLoc}%) of its range`
    : rrWhy ? `wait for a close above the 52-week high ${inrS(hi52)}`
    : ext20 > 3 ? `wait for a pullback towards the 20 EMA ${inrS(e20)} and a green candle`
    : setup === 'early' ? `early trend — wait for higher highs and the 50 EMA rising above the 200 EMA`
    : offHi > -0.05 ? `wait for a breakout above ${inrS(Math.max(hi20, hi52))} on volume ≥ 1.5× normal`
    : !RULES.buyGrades.includes(grade) ? `trend grade ${grade} — needs a stronger trend (A or A+)` : `no clean setup yet`;
  return { ...S, pass: true, warn, grade, ts, tn, setup, ss, det, sw, plan, rrWhy, conf, buy, wait, hl, wStage, wNote, ...(earnBlock ? { earn: edS } : {}) };
}

// close-only setup label used by the history check (planstats.js) — same thresholds, no intraday data
function labelClose(c, i, E20, E50, E200, R, niftyRet3m) {
  const p = c[i]; if (!(p > E50[i] && p > E200[i] && E20[i] > E50[i])) return null;
  const rs3 = p / c[i - 63] - 1 - niftyRet3m; if (!(rs3 > 0)) return null;
  const ext = (p / E20[i] - 1) * 100, hi20 = Math.max(...c.slice(i - 20, i));
  const rng = (Math.max(...c.slice(i - 15, i)) / Math.min(...c.slice(i - 15, i)) - 1) * 100;
  if (ext > RULES.maxExt20 || R[i] > RULES.maxRsi || (p / c[i - 20] - 1) * 100 > RULES.maxRun20) return null;
  if (p > hi20 && rng <= 14 && ext < 10) return 'breakout';
  if (ext > -3.5 && ext < 2.5 && R[i] >= 40 && R[i] <= 60 && hi20 / p - 1 > 0.03) return 'pullback';
  const W = c.slice(i - 61, i + 1); if (hhhl(W) && ext >= 0 && ext <= 8 && R[i] >= 55 && R[i] <= 70) return 'continuation';
  return null;
}

const SETUPS = { breakout: '🚀 Breakout', pullback: '↩️ Pullback', continuation: '📈 Trend continuation', early: '🌱 Early-stage trend', none: '— No setup' };
const exp = { RULES, REGIMES, SETUPS, maxPositions, byRank, classifyMarket, evaluate, labelClose, emaS, rsiS, atrW, hhhl, r2, tickUp, tickDn };
if (typeof module !== 'undefined') module.exports = exp;
