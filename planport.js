'use strict';
// ===== Shared by the app (planui.js), the history test (scripts/backtest.js) and the forward tracker (scripts/track.js) =====
// 1. Indian delivery-trade costs  2. building the portfolio from the plan's buy list  3. managing a trade day by day.
// One copy of these rules, so the plan you see, the history test and the paper portfolio can't drift apart.
(function (root) {
  // ---- 1. costs of a delivery (CNC) trade on NSE. Brokerage per executed order is either a % with a floor and a cap
  //         (brkPct / brkMin / brkMax) or a flat ₹ (brk). dp = depository charge per stock per day you sell, GST included.
  //         Groww (groww.in/pricing, checked 12 Nov 2026): brokerage 0.1% per order, min ₹5, max ₹20; DP ₹3.5 CDSL + ₹16.5
  //         Groww per sell + 18% GST = ₹23.60; NSE transaction 0.00307% + IPFT 0.0001%; SEBI 0.0001%; STT 0.1% both sides;
  //         stamp 0.015% on buying. (Paying from a UPI-mandate balance costs 1% brokerage at Groww — not modelled.)
  //         Zerodha: ₹0 delivery brokerage, DP ₹13.5 + GST = ₹15.93, NSE transaction 0.00297%.
  const BROKERS = {
    groww: { label: 'Groww', brkPct: 0.001, brkMin: 5, brkMax: 20, dp: 23.6, stt: 0.001, stamp: 0.00015, exch: 0.0000307, ipft: 0.000001, sebi: 0.000001, gst: 0.18 },
    zerodha: { label: 'Zerodha', brk: 0, dp: 15.93, stt: 0.001, stamp: 0.00015, exch: 0.0000297, sebi: 0.000001, gst: 0.18 },
  };
  const COSTS = BROKERS.groww;   // the history test and the paper portfolio use the owner's broker
  // 'other' = Zerodha's statutory rates with your own flat brokerage per order
  const costsFor = (broker, brk) => broker === 'other' ? { ...BROKERS.zerodha, label: 'Other', brk: Math.max(0, +brk || 0) } : BROKERS[broker] || COSTS;
  const brokerage = (value, c) => c.brkPct ? Math.min(c.brkMax ?? Infinity, Math.max(c.brkMin || 0, value * c.brkPct)) : (c.brk || 0);
  function buyCost(value, c = COSTS) { const b = brokerage(value, c), ex = value * (c.exch + c.sebi + (c.ipft || 0)); return value * (c.stt + c.stamp) + ex + b + c.gst * (b + ex); }
  function sellCost(value, c = COSTS) { const b = brokerage(value, c), ex = value * (c.exch + c.sebi + (c.ipft || 0)); return value * c.stt + ex + b + c.gst * (b + ex) + (c.dp || 0); }
  // estimated round trip for sizing: buy q at E, sell half at T1 and half later near T1 (two selling days)
  function tripCost(q, E, T1, c = COSTS) { const h = Math.floor(q / 2); return buyCost(q * E, c) + (h ? sellCost(h * T1, c) + sellCost((q - h) * T1, c) : sellCost(q * T1, c)); }

  // ---- 2. portfolio from the buy list (best confidence first)
  const maxPositions = cap => cap < 50000 ? 3 : cap <= 200000 ? 5 : cap <= 1000000 ? 8 : 10;
  // buy: [{s, plan:{E,R,T1}, conf, theme}] · o: {capital, riskPct, maxRisk, posPct, exposure, open:[{s, theme, qty, entry, sl}], costs, maxCostR}
  function buildPortfolio(buy, o) {
    const cap = o.capital, riskAmt = cap * o.riskPct / 100, maxRiskAmt = cap * o.maxRisk / 100, expCap = cap * o.exposure / 100, posCap = cap * o.posPct / 100, nMax = maxPositions(cap);
    const open = o.open || [], held = new Set(open.map(t => t.s)), maxCostR = o.maxCostR ?? 0.15;
    let inv = open.reduce((s, t) => s + t.qty * t.entry, 0), risk = open.reduce((s, t) => s + Math.max(0, t.entry - t.sl) * t.qty, 0), n = open.length;
    const used = new Map(open.filter(t => t.theme).map(t => [t.theme, t.s])), picks = [], skipped = [];
    const openInv = inv, openRisk = risk;
    const slip = o.slip || 0;
    const advCapPct = o.advCapPct ?? o.maxAdvPct ?? null;
    for (const b of buy) {
      const th = b.theme, E = b.plan.E, R = b.plan.R;
      const worstE = slip ? E * (1 + slip) : E;
      const worstR = slip ? R + (worstE - E) : R;
      if (held.has(b.s)) { skipped.push([b, 'already held']); continue; }
      if (th && used.has(th)) { skipped.push([b, `same sector as ${String(used.get(th)).replace(/\.(NS|BO)$/, '')} (${th}) — one bet, not two`]); continue; }
      if (n >= nMax) { skipped.push([b, `position limit reached (${nMax} for this capital)`]); continue; }
      const lim = [[riskAmt / worstR, 'risk per trade'], [posCap / worstE, `${o.posPct}% per-stock limit`], [(expCap - inv) / worstE, `${o.exposure}% exposure cap`], [(maxRiskAmt - risk) / worstR, `${o.maxRisk}% total-risk limit`]];
      const adv = b.adv || (b.plan && b.plan.adv) || b.avgVol;
      if (advCapPct && isFinite(adv) && adv > 0) {
        lim.push([Math.floor(adv * advCapPct), `${(advCapPct * 100).toFixed(1)}% ADV liquidity cap`]);
      }
      const q = Math.floor(Math.min(...lim.map(x => x[0]))), bind = lim.reduce((a, x) => x[0] < a[0] ? x : a)[1];
      if (!(q >= 1)) { skipped.push([b, `no room left: ${bind}${worstE > posCap ? ` (one share costs ₹${Math.round(worstE).toLocaleString('en-IN')})` : ''}`]); continue; }
      if (q * worstR < 0.5 * riskAmt) { skipped.push([b, `only ${q} share${q === 1 ? '' : 's'} fit (₹${Math.round(q * worstE).toLocaleString('en-IN')}) under the ${bind} — too small to be worth it`]); continue; }
      const cost = tripCost(q, worstE, b.plan.T1, o.costs || COSTS), costR = cost / (q * worstR);
      if (costR > maxCostR) { skipped.push([b, `charges ≈ ₹${Math.round(cost)} would eat ${Math.round(costR * 100)}% of the ₹${Math.round(q * worstR)} at risk — position too small for the fixed costs`]); continue; }
      picks.push({ ...b, q, cost: q * worstE, risk: q * worstR, fees: cost, feesR: costR, bind }); inv += q * worstE; risk += q * worstR; n++; if (th) used.set(th, b.s);
    }
    return { cap, riskAmt, maxRiskAmt, expCap, posCap, nMax, picks, skipped, inv, risk, openInv, openRisk, nOpen: open.length };
  }

  // ---- 3. one trading day for one position, on that day's bar [t, o, h, l, c, v]. Orders are GTT-style:
  //   stop and T1 / T3 fire intraday (a gap through the stop fills at the open); breakeven, trailing and the time stop
  //   are decided on the close and act from the next open. Same bar touching stop and target → stop first (conservative).
  //   p: {s, entry, qty, rem, sl, R0, T1, T3, half, best, days, exitNext}; ind: {e20, lo5} after this close.
  //   Returns sells [{qty, px, why}].
  // ---- shared exit rules: the simulator (manageDay) and the app's trade advice (tradeActions, used by planui trAdvice)
  //      read these, so what the history test assumes and what the app tells you to do cannot drift apart.
  const slLimit = sl => sl * 0.99;                                  // the GTT stop-loss's limit sits 1% under its trigger (planui plTicket)
  const trailLevel = ind => ind && isFinite(ind.e20) && isFinite(ind.lo5) ? Math.max(ind.e20, ind.lo5) : null;
  // exit decided on a close, acted on at the next open. p: {entry, R0, half, days, best}; c: that close; ind: {e20, lo5}
  function closeExit(p, c, ind) {
    const tr = p.half ? trailLevel(ind) : null;
    if (tr != null && c < tr) return 'trail (close below 20 EMA / 5-day low)';
    if (p.days >= 15 && p.best < p.entry + p.R0) return 'time stop (15 sessions without +1R)';
    if (p.days >= 40) return 'max holding (8 weeks)';
    return null;
  }
  function manageDay(p, bar, ind) {
    const [, o, h, l, c] = bar, out = [];
    const sell = (q, px, why) => { q = Math.min(q, p.rem); if (q > 0) { out.push({ qty: q, px, why }); p.rem -= q; } };
    if (p.exitNext) {
      sell(p.rem, o, p.exitNext);
      if (out.length && o === h && o === l && o < p.entry) out[out.length - 1].circuitLocked = true;
      return out;
    }
    p.days++;
    // gap through the stop: a GTT stop-loss with a limit does NOT fill if the open is below that limit. The model assumes
    // you sell at the open by hand (the plan tells you to); limitMiss marks those fills so they can be counted.
    if (o <= p.sl) {
      sell(p.rem, o, p.sl >= p.entry ? 'stop (gap, breakeven/trail)' : 'stop (gap down)');
      if (out.length) {
        if (o < slLimit(p.sl)) out[out.length - 1].limitMiss = true;
        if (o === h && o === l && o < p.entry) out[out.length - 1].circuitLocked = true;
      }
      return out;
    }
    if (l <= p.sl) { sell(p.rem, p.sl, p.sl >= p.entry ? 'stop (breakeven/trail)' : 'stop'); return out; }
    if (!p.half && h >= p.T1) { const q = Math.max(1, Math.floor(p.qty / 2)); sell(q, Math.max(o, p.T1), 'T1 half'); p.half = true; }
    if (p.rem > 0 && h >= p.T3) { sell(p.rem, Math.max(o, p.T3), 'T3'); return out; }
    p.best = Math.max(p.best, c);
    if (p.rem > 0) {
      if (p.sl < p.entry && p.best >= p.entry + p.R0) p.sl = p.entry;                                   // breakeven
      p.exitNext = closeExit(p, c, ind);
    }
    return out;
  }
  // the app's advice for one open trade today, by the same rules as manageDay.
  // t: {entry, sl, R0, t1, t3, sold (any sale made?), rem (shares left)}; m: {price (live), close (last close), bestClose (highest
  // close since entry), e20, lo5, sessions (held; counts the entry day, as manageDay does)}. Returns [colour class, text], most urgent first.
  // t3 = the remainder's target (4R, as the plan and manageDay use it); it is the exit for the second half, not T2.
  const f2 = v => '₹' + (Math.round(v * 100) / 100).toFixed(2);
  function tradeActions(t, m) {
    const lim = slLimit(t.sl), tr = trailLevel({ e20: m.e20, lo5: m.lo5 }), bestR = (m.bestClose - t.entry) / t.R0, n = m.sessions;
    if (m.price <= t.sl) return ['dn', m.price < lim ? `🔴 Below the stop ${f2(t.sl)}: a stop-loss with limit ${f2(lim)} would NOT fill — sell at market now` : `🔴 At or below the stop ${f2(t.sl)} — sell and record the exit`];
    if (t.sold && tr != null && m.close < tr) return ['dn', `🔴 Closed below ${f2(tr)} (20 EMA / 5-day low) — exit the remaining ${t.rem} at the next open`];
    if (!t.sold && m.price >= t.t1) return ['up', `🟢 Target 1 reached — sell about half (${Math.floor(t.rem / 2) || t.rem}) and trail the rest`];
    if (t.sold && t.t3 && m.price >= t.t3) return ['up', `🟢 Target 3 reached (${f2(t.t3)}) — sell the remaining ${t.rem} now`];
    if (t.sl < t.entry && bestR >= 1) return ['up', `🟡 Up 1R — move the stop to breakeven ${f2(t.entry)}`];
    if (t.sold && tr != null && tr > t.sl && tr < m.price) return ['up', `🟡 Trail: raise the stop to ${f2(tr)} (20 EMA / 5-day low)`];
    if (n >= 40) return ['dn', `🟠 Max holding: ${n} sessions (8 weeks) — exit at the next open`];
    if (n >= 15 && bestR < 1) return ['dn', `🟠 Time stop: ${n} sessions without +1R — exit or tighten`];
    return ['mut', `✔ Hold — stop ${f2(t.sl)}${n ? ` · ${n} session${n === 1 ? '' : 's'} held` : ''}`];
  }
  // Refuses GTT tickets from a plan that is too old or came from a thin run. P = plan.json (built by scripts/plan.js).
  function planGate(P, nowSec) {
    if (!P || !P.asOf) return { ok: false, why: 'no daily plan yet — it appears after the evening refresh' };
    if (nowSec / 86400 - Date.parse(P.asOf + 'T15:30:00+05:30') / 864e5 > 4) return { ok: false, why: `plan is from ${P.asOf} — too old to place orders from` };
    if (!P.counts || !(P.counts.checked > 0)) return { ok: false, why: 'plan was built from no stocks — do not place orders' };
    return { ok: true, why: '' };
  }
  // a GTT buy-stop placed for the next session: trigger E, limit E × (1 + slip). Filled at max(open, E) if the price
  // reaches E and the open is not above the limit (a gap above the limit = no fill, don't chase).
  function fillBuy(E, bar, slip = 0.005) { const [, o, h] = bar, lim = E * (1 + slip); if (h < E || o > lim) return null; return Math.max(o, E); }

  // ---- business themes for "one stock per sector": Yahoo's sectors are too broad to mean "moves together"
  //      (Consumer Cyclical = auto parts + online retail + hotels + textiles), so group by theme built from the industry
  const THEMES = [['Pharma & biotech', /Drug Manufacturers|Biotechnology|Pharmaceutical/], ['Hospitals & health services', /Medical|Health Information|Diagnostics|Healthcare Plans/],
    ['Auto & auto parts', /^Auto|Recreational Vehicles/], ['Textiles & apparel', /Textile|Apparel Manufacturing|Footwear/], ['Retail & e-commerce', /Retail|Department Stores/], ['Jewellery & luxury', /Luxury/],
    ['Hotels, travel & leisure', /Lodging|Resorts|Travel|Leisure|Restaurants|Gambling/], ['Media & entertainment', /Entertainment|Broadcasting|Publishing|Advertising|Electronic Gaming/],
    ['Metals & mining', /Steel|Copper|Aluminum|Industrial Metals|Gold|Silver|Precious Metals|Coal|Mining/], ['Chemicals & fertilisers', /Chemical|Agricultural Inputs/],
    ['Cement & building materials', /Building Materials|Building Products/], ['Paper & packaging', /Paper|Packaging|Lumber/], ['Oil, gas & fuels', /Oil & Gas/], ['Power & utilities', /^Utilities/],
    ['Banks', /^Banks/], ['NBFCs & lenders', /Credit Services|Mortgage Finance|Financial Conglomerates/], ['Brokers, AMCs & exchanges', /Capital Markets|Asset Management|Financial Data/], ['Insurance', /Insurance/],
    ['IT services & software', /Information Technology|Software/], ['Electronics & semiconductors', /Semiconductor|Electronic|Computer Hardware|Scientific & Technical|Communication Equipment/], ['Telecom', /Telecom/],
    ['Defence & aerospace', /Aerospace|Defense/], ['Capital goods & engineering', /Electrical Equipment|Industrial Machinery|Metal Fabrication|Farm & Heavy|Industrial Distribution|Tools|Pollution/],
    ['Construction & infrastructure', /Engineering & Construction|Infrastructure Operations|Construction/],
    ['Logistics & shipping', /Marine Shipping|Trucking|Freight|Railroads|Airlines|Airports|Logistics/], ['Real estate', /Real Estate|REIT/],
    ['FMCG & food', /Packaged Foods|Household|Personal Products|Beverages|Tobacco|Confectioners|Farm Products|Food Distribution|Grocery/]];
  const themeOf = (ind, sec) => { const t = THEMES.find(x => x[1].test(ind || '')); return t ? t[0] : (sec || ''); };

  // ---- 5. Kelly Criterion & Half-Kelly dynamic position sizing ----
  // p: win rate (0..1), b: win/loss payoff ratio (avgWinR / avgLossR)
  // Kelly fraction f* = (p * b - (1 - p)) / b
  // Half-Kelly = f* / 2 (recommended for swing trading to prevent tail ruin)
  function calcKelly(p, b, fraction = 0.5, cap = 0.02) {
    if (!(p > 0) || !(b > 0)) return { kelly: 0, halfKelly: 0, recRiskPct: 0.5, edge: false };
    const q = 1 - p;
    const fStar = (p * b - q) / b;
    if (fStar <= 0) return { kelly: 0, halfKelly: 0, recRiskPct: 0.25, edge: false };
    const half = fStar * fraction;
    const recRiskPct = Math.max(0.25, Math.min(Math.round(half * 1000) / 10, cap * 100));
    return { kelly: Math.round(fStar * 1000) / 1000, halfKelly: Math.round(half * 1000) / 1000, recRiskPct, edge: true };
  }

  // ---- 6. Monte Carlo Stress Test & Risk-of-Ruin (Bootstrap Resampling) ----
  function runMonteCarlo(trades, opts = {}) {
    const R = (trades || []).map(t => typeof t === 'number' ? t : (t && isFinite(t.R) ? t.R : null)).filter(x => x !== null);
    if (R.length < 5) return null;
    const numSims = opts.simulations || 1000;
    const riskPct = (opts.riskPct || 1) / 100;
    const startCap = opts.startCapital || 100000;
    const ruinCutoff = opts.ruinThreshold || 0.20;
    const severeCutoff = opts.severeRuinThreshold || 0.30;

    const maxDDs = [], endEquities = [], maxLossStreaks = [];
    let ruinCount = 0, severeRuinCount = 0;

    for (let s = 0; s < numSims; s++) {
      let cap = startCap, peak = startCap, dd = 0, streak = 0, maxStreak = 0;
      for (let i = 0; i < R.length; i++) {
        const idx = Math.floor(Math.random() * R.length);
        const r = R[idx];
        const rRisk = cap * riskPct;
        cap += rRisk * r;
        if (cap < 0) cap = 0;
        if (cap > peak) peak = cap;
        const currentDD = peak > 0 ? (peak - cap) / peak : 1;
        if (currentDD > dd) dd = currentDD;
        if (r <= 0) {
          streak++;
          if (streak > maxStreak) maxStreak = streak;
        } else {
          streak = 0;
        }
      }
      maxDDs.push(dd);
      endEquities.push(cap);
      maxLossStreaks.push(maxStreak);
      if (dd >= ruinCutoff) ruinCount++;
      if (dd >= severeCutoff) severeRuinCount++;
    }

    maxDDs.sort((a, b) => a - b);
    endEquities.sort((a, b) => a - b);
    maxLossStreaks.sort((a, b) => a - b);
    const q = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];

    return {
      simulations: numSims,
      tradesSampled: R.length,
      maxDD: {
        median: Math.round(q(maxDDs, 0.50) * 1000) / 10,
        p95: Math.round(q(maxDDs, 0.95) * 1000) / 10,
        p99: Math.round(q(maxDDs, 0.99) * 1000) / 10,
        worst: Math.round(maxDDs[maxDDs.length - 1] * 1000) / 10
      },
      equity: {
        median: Math.round(q(endEquities, 0.50)),
        p05: Math.round(q(endEquities, 0.05)),
        p95: Math.round(q(endEquities, 0.95))
      },
      maxLossStreak: {
        median: q(maxLossStreaks, 0.50),
        p95: q(maxLossStreaks, 0.95),
        worst: maxLossStreaks[maxLossStreaks.length - 1]
      },
      riskOfRuin20: Math.round((ruinCount / numSims) * 1000) / 10,
      riskOfRuin30: Math.round((severeRuinCount / numSims) * 1000) / 10
    };
  }

  // ---- 8. Mathematical expectancy & geometric compounding trajectory ----
  function calcExpectancy(winRate, payoffRatio, riskPct = 1.0) {
    const W = Math.max(0, Math.min(1, winRate));
    const R = Math.max(0, payoffRatio);
    const r = Math.max(0.001, riskPct / 100);
    // E in R-multiples: W * R - (1 - W) * 1.0
    const E = (W * R) - ((1 - W) * 1.0);
    // Geometric growth per trade: (1 + r * R)^W * (1 - r)^(1 - W) - 1
    const g = Math.pow(1 + r * R, W) * Math.pow(1 - r, 1 - W) - 1;
    // Expected max loss streak in 100 trades (95% confidence):
    const pLoss = 1 - W;
    const streak95 = (pLoss > 0 && pLoss < 1) ? Math.max(1, Math.round(Math.log(100 / (1 - 0.95)) / Math.log(1 / pLoss))) : 1;
    const estMaxDD = Math.min(99.9, (1 - Math.pow(1 - r, streak95 * 1.25)) * 100);
    return { E, g, streak95, estMaxDD };
  }

  // ---- 5. Indian income tax on closed delivery trades (Stage 3 of the analyst review, 7 Dec 2026), for the trade journal
  // and the paper portfolio. lots: [{ buy: 'YYYY-MM-DD', sell: 'YYYY-MM-DD', qty, bp, sp }] - one per sale.
  //   held 12 months or less -> short-term gain (STCG): 15% for sales before 23 Jul 2024, 20% from then
  //   held more than 12 months -> long-term gain (LTCG): 10% / 12.5%, only above the yearly exemption (₹1 lakh / ₹1.25 lakh)
  //   + 4% cess. Charges except STT reduce the gain (brokerage, exchange / SEBI fees, GST, stamp, DP: cost of buying and
  //   selling); STT is not deductible. Losses: a short-term loss can be set off against short- or long-term gains, a
  //   long-term loss only against long-term gains; what's left is carried forward 8 years (needs the ITR filed on time).
  //   Surcharge and the basic-exemption shortfall (when total income is below the slab limit) are left out.
  function tradeTax(lots, c = COSTS) {
    const fyOf = d => { const y = +d.slice(0, 4); return +d.slice(5, 7) >= 4 ? y : y - 1; }, Y = {};
    for (const l of lots) {
      if (!l || !(l.qty > 0) || !(l.bp > 0) || !(l.sp > 0) || !l.sell) continue;
      const bv = l.qty * l.bp, sv = l.qty * l.sp, fees = buyCost(bv, c) + sellCost(sv, c), stt = (bv + sv) * c.stt;
      const days = l.buy ? (Date.parse(l.sell) - Date.parse(l.buy)) / 864e5 : 0, lt = days > 365, pre = l.sell < '2024-07-23';
      const y = Y[fyOf(l.sell)] = Y[fyOf(l.sell)] || { fy: fyOf(l.sell), gross: 0, fees: 0, st: 0, lt: 0, stPre: 0, ltPre: 0, n: 0 };
      const g = sv - bv - (fees - stt);                       // capital gain: charges other than STT deducted
      y.gross += sv - bv; y.fees += fees; y.n++;
      if (lt) { y.lt += g; if (pre) y.ltPre += g; } else { y.st += g; if (pre) y.stPre += g; }
    }
    let cST = 0, cLT = 0; const out = [];                     // losses carried forward (short-term ones can absorb either kind)
    for (const y of Object.values(Y).sort((a, b) => a.fy - b.fy)) {
      let st = y.st, lt = y.lt;
      if (st < 0 && lt > 0) { const u = Math.min(-st, lt); lt -= u; st += u; }   // this year's short-term loss against long-term gains
      if (lt > 0) { const u = Math.min(cLT, lt); lt -= u; cLT -= u; }
      if (st > 0) { const u = Math.min(cST, st); st -= u; cST -= u; }
      if (lt > 0) { const u = Math.min(cST, lt); lt -= u; cST -= u; }
      if (st < 0) { cST += -st; st = 0; } if (lt < 0) { cLT += -lt; lt = 0; }
      const late = y.fy >= 2024, exempt = late ? 125000 : 100000;
      const stRate = y.st > 0 && y.stPre > 0 ? (0.15 * y.stPre + 0.20 * (y.st - y.stPre)) / y.st : late ? (y.stPre > 0 ? 0.15 : 0.20) : 0.15;
      const ltRate = y.lt > 0 && y.ltPre > 0 ? (0.10 * y.ltPre + 0.125 * (y.lt - y.ltPre)) / y.lt : late ? (y.ltPre > 0 ? 0.10 : 0.125) : 0.10;
      const ltTaxable = Math.max(0, lt - exempt), tax = (st * Math.min(0.2, Math.max(0.15, stRate)) + ltTaxable * Math.min(0.125, Math.max(0.10, ltRate))) * 1.04;
      const net = y.gross - y.fees;
      out.push({ fy: y.fy, label: y.fy + '-' + String((y.fy + 1) % 100).padStart(2, '0'), n: y.n, gross: Math.round(y.gross), fees: Math.round(y.fees), net: Math.round(net),
        st: Math.round(y.st), lt: Math.round(y.lt), stTaxed: Math.round(st), ltTaxed: Math.round(ltTaxable), tax: Math.round(tax), after: Math.round(net - tax),
        carry: Math.round(cST + cLT) });
    }
    return out;
  }

  const API = { COSTS, BROKERS, tradeTax, costsFor, brokerage, buyCost, sellCost, tripCost, maxPositions, buildPortfolio, manageDay, fillBuy, THEMES, themeOf, slLimit, trailLevel, closeExit, tradeActions, planGate, calcKelly, runMonteCarlo, calcExpectancy };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.PlanPort = API;
})(typeof self !== 'undefined' ? self : this);
