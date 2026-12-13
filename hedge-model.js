/* hedge-model.js: TradeBlade's hedge analysis model, one file read by the Hedge Analysis page (ev-analysis.html,
   the website's math.html) and the Command Center's pair card. What each ending of an evaluation makes, start to
   finish, the odds of each (no edge on direction: target first stop/(target+stop)), the average per evaluation, the
   average for an account at each stage, and per month with funded accounts side by side.
   Costs per trade are measured (commission + entry and exit fills, 2026-11-11), with the stop-limit savings.
   Fees: Lucid $150.50, Apex $49 + $129 activation. Kept in step with EVAL_FARMING_PLAYBOOK.md ("the ladder AS RUN").
   TradeBlade's own per-event fee is taken off each ending (tb on a step = the fee for the ending it loses into), the
   schedule in cloudflare-worker/billing-core.js BILL_FEES (2026-10-20): Lucid eval failed $4; blown before payout 1 on
   trade 1 $11, trade 2 $20, trade 3 $21; payout 1 $0; blown after payout 1, any trade, $14. Apex events are not priced
   there yet (billingFee returns 0 for Apex), so Apex endings carry none. Change both together. */
var TBHedge = (function(){
  const COST = { "2/2": 10.05, "2/6": 34.60, "1/3": 18.89, "1/6": 30.90, "1/7": 31.68, "1/5": 32.00 };
  const SAVE_STOP = 1.44, SAVE_TARGET = 0.65;
  const FIRMS = {
    apex: {
      name: "Apex", fees: [["Evaluation fee", 49]], onPass: [["Activation fee", 129]],
      steps: [
        { id: "ev", name: "Evaluation", sz: "2/2", per: 1, tgt: 3000, stp: 2000, tT: 1, tS: 2, win: "f0", lose: "Evaluation fails", },
        { id: "f0", name: "Funded, trade 1", sz: "1/3", per: 3, tgt: 1800, stp: 1000, tT: 1, tS: 1, win: "f1", rec: "Funded, blew on trade 1", },
        { id: "f1", name: "Funded, trade 2", sz: "1/6", per: 6, tgt: 1060, stp: 1000, tT: 1, tS: 1, win: "f2", rec: "Funded, blew on trade 2", },
        { id: "f2", name: "Funded, trades 3-5", sz: "1/7", per: 7, tgt: 740, stp: 2760, tT: 3, tS: 3, win: "f3", lose: "Funded, blew on trades 3-5", pay: 1500, },
        { id: "f3", name: "Payout 1", sz: "1/5", per: 5, tgt: 1500, stp: 2000, tT: 5, tS: 2, win: "END", lose: "Payout 1, then blew", pay: 1500,
          finalBlow: { per: 5, stp: 2000, tS: 2, sz: "1/5" }, finalName: "Payout 2, then blew", },
      ],
    },
    lucid: {
      name: "Lucid", fees: [["Evaluation fee", 150.50]], onPass: [],
      steps: [
        { id: "ev", name: "Evaluation", sz: "2/2", per: 1, tgt: 3000, stp: 2000, tT: 1, tS: 1, win: "t1", lose: "Evaluation fails", tb: 4, },
        { id: "t1", name: "Funded, trade 1", sz: "2/6", per: 3, tgt: 1640, stp: 2000, tT: 1, tS: 1, win: "t2", lose: "Funded, blew on trade 1", tb: 11, },
        { id: "t2", name: "Funded, trade 2", sz: "1/6", per: 6, tgt: 1640, stp: 2000, tT: 1, tS: 1, win: "t3", lose: "Funded, blew on trade 2", tb: 20, },
        { id: "t3", name: "Funded, trade 3", sz: "1/7", per: 7, tgt: 820, stp: 3180, tT: 1, tS: 1, win: "r", lose: "Funded, blew on trade 3", pay: 1800, tb: 21, },
        { id: "r", name: "Payout 1", sz: "1/5", per: 5, tgt: 0, stp: 2000, tT: 0, tS: 1, win: null, lose: "Payout 1, then blew", minOnly: true, tb: 14, },
      ],
    },
  };
  function model(f){
    const d = FIRMS[f], S = {}; d.steps.forEach(s => S[s.id] = s);
    const ends = [];           // {name, lines, net, p}
    function trade(L, s, won){
      const hedge = won ? -s.per * s.tgt / 10 : s.per * s.stp / 10;
      const n = won ? s.tT : s.tS;
      L.hedge.push([s.name + (won ? ": target hit" : ": stop hit"), hedge]);
      L.cost += n * COST[s.sz] - n * Number(s.sz.split("/")[1]) * (won ? SAVE_TARGET : SAVE_STOP);
      L.trades += n;
    }
    function value(L){ return L.fees.reduce((a, x) => a - x[1], 0) + L.hedge.reduce((a, x) => a + x[1], 0) + L.pay - L.cost - L.tb; }
    function walk(id, L, p){
      const s = S[id];
      let pw = s.stp ? s.stp / (s.tgt + s.stp) : 0;
      if(s.minOnly){ const E = clone(L); trade(E, s, false); E.tb += s.tb || 0; ends.push({ name: s.lose, L: E, p: p, step: id }); return; }
      let pExitWin = pw, pExitLose = 1 - pw, loop = 0;
      if(s.rec){ const r = (1 - pw) * 0.5; pExitWin = pw / (1 - r); pExitLose = (1 - pw) * 0.5 / (1 - r); loop = r / (1 - r); }
      s._p = { win: pw, exitWin: pExitWin, exitLose: pExitLose, loops: loop };
      const E = clone(L);
      if(s.rec){ trade(E, s, false); trade(E, s, false); } else trade(E, s, false);
      E.tb += s.tb || 0;
      ends.push({ name: s.rec || s.lose, L: E, p: p * pExitLose, step: id, loops: p * pExitLose * 0 });
      const W = clone(L); trade(W, s, true); if(s.pay) W.pay += s.pay;
      if(id === "ev") d.onPass.forEach(x => W.fees.push(x));
      if(s.win === "END"){ const F = clone(W); const b = s.finalBlow; trade(F, { name: "Next climb", sz: b.sz, per: b.per, tgt: 0, stp: b.stp, tT: 0, tS: b.tS }, false); F.pay += 0;
        ends.push({ name: s.finalName, L: F, p: p * pExitWin, step: id, min: true }); return; }
      walk(s.win, W, p * pExitWin);
    }
    const clone = L => ({ fees: L.fees.slice(), hedge: L.hedge.slice(), pay: L.pay, cost: L.cost, trades: L.trades, tb: L.tb });
    walk(d.steps[0].id, { fees: d.fees.slice(), hedge: [], pay: 0, cost: 0, trades: 0, tb: 0 }, 1);
    ends.forEach(e => e.net = value(e.L));
    let loopCost = 0;
    d.steps.forEach(s => { if(s.rec){ const reachP = ends.filter(e => d.steps.indexOf(S[e.step]) >= d.steps.indexOf(s)).reduce((a, e) => a + e.p, 0);
      const c = 2 * COST[s.sz] - Number(s.sz.split("/")[1]) * (SAVE_STOP + SAVE_TARGET); s._loopCost = c; loopCost += reachP * s._p.loops * c; } });
    const ev = ends.reduce((a, e) => a + e.p * e.net, 0) - loopCost;
    const reach = {}, avg = {}, loopAt = {};
    d.steps.forEach((s, i) => {
      const below = ends.filter(e => d.steps.indexOf(S[e.step]) >= i);
      const pr = below.reduce((a, e) => a + e.p, 0); reach[s.id] = pr;
      let lc = 0; d.steps.forEach((t, j) => { if(t.rec && j >= i){ const rp = ends.filter(e => d.steps.indexOf(S[e.step]) >= j).reduce((a, e) => a + e.p, 0); lc += rp * t._p.loops * t._loopCost; } });
      avg[s.id] = (below.reduce((a, e) => a + e.p * e.net, 0) - lc) / pr; loopAt[s.id] = lc / pr;
    });
    return { d, S, ends, ev, reach, avg, loopAt };
  }


  // days a funded account lasts (one trade a day, same odds; payout endings at their least); 2.5 evaluations fill one
  const SEATS = { lucid: { days: 2.09, max: 5 }, apex: { days: 10.57, max: 20 } };
  function monthly(f){ const m = model(f); return 2.5 * m.ev / SEATS[f].days * 21; }
  // the page's stage id for a ladder step ("ev", Lucid "t1".."t3"/"r", Apex "f0".."f3")
  // The working behind one stage's average (the pair card's little box): each way an account at this stage can end, its
  // share and what it makes, weighted so the rows add up to the average; and the same average split into its parts.
  function detail(f, id){
    const m = model(f), i = id && m.S[id] ? m.d.steps.indexOf(m.S[id]) : 0, st = m.d.steps[i];
    const below = m.ends.filter(e => m.d.steps.indexOf(m.S[e.step]) >= i), pr = below.reduce((a, e) => a + e.p, 0);
    const rows = below.map(e => ({ name: e.name, share: e.p / pr, net: e.net, w: e.p * e.net / pr }));
    const loop = m.loopAt[st.id] || 0;
    const sum = g => below.reduce((a, e) => a + e.p * g(e.L), 0) / pr;
    const parts = { fees: sum(L => L.fees.reduce((a, x) => a + x[1], 0)), hedge: sum(L => L.hedge.reduce((a, x) => a + x[1], 0)),
                    pay: sum(L => L.pay), cost: sum(L => L.cost) + loop, tb: sum(L => L.tb) };
    return { firm: m.d.name, stage: st.id, stageName: st.name, avg: m.avg[st.id], rows: rows, loop: loop, parts: parts };
  }
  return { FIRMS: FIRMS, SEATS: SEATS, model: model, monthly: monthly, detail: detail };
})();
