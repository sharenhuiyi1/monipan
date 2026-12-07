// file: test-engine.mjs — 引擎自检（node test-engine.mjs）
import assert from "node:assert/strict";
import {
  CONFIG, byId, createAccount, openPosition, closePosition,
  markToMarket, totals, liquidationPrice, openMargin, notional, tickValue, marginRateOf,
  maxLeverage, rateForLeverage,
  fillPrice, commissionOf, roundTripCost, spreadCost, spreadOf,
} from "./public/engine.js";

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log("  ✓", name); };

ok("黄金：名义价值 / 6% 保证金 / 一跳 10 美元", () => {
  const gc = byId("GC");
  assert.equal(notional(gc, 1, 3821.97), 382197);
  assert.equal(+openMargin(gc, 1, 3821.97).toFixed(2), 22931.82);
  assert.equal(tickValue(gc, 1), 10);
});

ok("玉米：美分报价已折算，一跳 12.5 美元", () => {
  const c = byId("C");
  assert.equal(notional(c, 1, 460.363), 23018.15); // 5000 蒲式耳 × 4.60363 美元
  assert.equal(tickValue(c, 1), 12.5);
  assert.equal(+openMargin(c, 1, 460.363).toFixed(2), 1381.09);
});

ok("VIX：一跳 50 美元，保证金两成", () => {
  const vx = byId("VX");
  assert.equal(tickValue(vx, 1), 50);
  assert.equal(marginRateOf(vx), 0.2);
});

ok("开多仓冻结资金 + 手续费", () => {
  const a = createAccount();
  const r = openPosition(a, "GC", 1, 1, 3821.97);
  assert.equal(r.ok, true);
  assert.equal(+a.cash.toFixed(2), +(100000 - 22931.82 - 2.4).toFixed(2));
  assert.equal(+totals(a, { GC: 3821.97 }).equity.toFixed(2), +(100000 - 2.4).toFixed(2));
});

ok("做多涨 8 美元 = 赚 800", () => {
  const a = createAccount();
  openPosition(a, "GC", 1, 1, 3821.97);
  assert.equal(+totals(a, { GC: 3829.97 }).unreal.toFixed(2), 800);
});

ok("做空：跌赚，涨亏", () => {
  const a = createAccount();
  openPosition(a, "GC", -1, 1, 3821.97);
  assert.equal(+totals(a, { GC: 3813.97 }).unreal.toFixed(2), 800);
  assert.equal(+totals(a, { GC: 3829.97 }).unreal.toFixed(2), -800);
});

ok("强平价 = 保证金亏到维持线（65%）", () => {
  const a = createAccount();
  const { position } = openPosition(a, "GC", 1, 1, 3821.97);
  const buffer = position.margin * (1 - CONFIG.maintainRatio);
  assert.equal(+liquidationPrice(position).toFixed(2), +(3821.97 - buffer / 100).toFixed(2));
});

ok("跌破强平价触发爆仓", () => {
  const a = createAccount();
  const { position } = openPosition(a, "GC", 1, 1, 3821.97);
  const events = markToMarket(a, { GC: liquidationPrice(position) - 1 });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "liq");
  assert.equal(a.positions.length, 0);
  assert.ok(events[0].trade.netPnl < 0);
});

ok("资金不够时拒绝开仓", () => {
  const a = createAccount();
  const r = openPosition(a, "ES", 1, 10, 7302.25); // 10 手标普500 = 365 万名义，保证金 18 万
  assert.equal(r.ok, false);
  assert.match(r.error, /可用资金不够/);
});

ok("平仓落袋并扣双边手续费", () => {
  const a = createAccount();
  const { position } = openPosition(a, "CL", 1, 2, 84.6);
  const r = closePosition(a, position.id, 85.6);
  assert.equal(+r.trade.pnl.toFixed(2), 2000);
  // 原油开 2.5/手，平今 5/手 → 2 手共 15
  assert.equal(+r.trade.netPnl.toFixed(2), +(2000 - 2.5 * 2 - 5 * 2).toFixed(2));
});

ok("多品种同时持仓各自计保证金", () => {
  const a = createAccount();
  openPosition(a, "C", 1, 3, 460);
  openPosition(a, "NQ", -1, 1, 26800);
  const t = totals(a, { C: 460, NQ: 26800 });
  const expect = 460 * 50 * 3 * 0.06 + 26800 * 20 * 0.05 * 1.2; // NQ 6%
  assert.ok(Math.abs(t.frozen - expect) < 1e-6);
});

ok("杠杆：倍率越高保证金越少、强平越近", () => {
  const gc = byId("GC");
  assert.equal(maxLeverage(gc), 16); // 6% → 16 倍
  const c = byId("C"); // 玉米 1 手 = 5000 蒲式耳 × 4.60 ≈ $23,018，1 倍也开得起
  const low = createAccount();
  const pLow = openPosition(low, "C", 1, 1, 460, { leverage: 1 }).position;
  const high = createAccount();
  const pHigh = openPosition(high, "C", 1, 1, 460, { leverage: 16 }).position;
  assert.equal(+pLow.margin.toFixed(2), 23000);
  assert.equal(+pHigh.margin.toFixed(2), 1437.5);
  assert.ok(pHigh.margin * (1 - CONFIG.maintainRatio) < pLow.margin * (1 - CONFIG.maintainRatio));
  assert.ok(liquidationPrice(pHigh) > liquidationPrice(pLow)); // 高杠杆强平线离市价更近
});

ok("杠杆超上限会被夹住", () => {
  const vx = byId("VX");
  assert.equal(maxLeverage(vx), 5); // 20% → 5 倍
  const a = createAccount();
  const p = openPosition(a, "VX", 1, 1, 20, { leverage: 50 }).position;
  assert.equal(p.leverage, 5);
});

ok("止盈触发：多头到价自动平", () => {
  const a = createAccount();
  const p = openPosition(a, "GC", 1, 1, 3800, { leverage: 10, tp: 3850 }).position;
  const events = markToMarket(a, { GC: 3851 });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "tp");
  assert.equal(+events[0].trade.netPnl.toFixed(2), +(50 * 100 - 2.4 - 4.8).toFixed(2)); // 开 2.4 + 平今 4.8
  assert.equal(a.positions.length, 0);
  assert.equal(p.tp, 3850);
});

ok("止损触发：空头反弹到价自动平", () => {
  const a = createAccount();
  openPosition(a, "CL", -1, 1, 85, { leverage: 10, sl: 86 });
  const events = markToMarket(a, { CL: 86.2 });
  assert.equal(events[0].kind, "sl");
  assert.ok(events[0].trade.netPnl < 0);
});

ok("止损优先于止盈（同一跳都被触碰时）", () => {
  const a = createAccount();
  openPosition(a, "GC", 1, 1, 3800, { leverage: 10, tp: 3820, sl: 3790 });
  const events = markToMarket(a, { GC: 3780 });
  assert.equal(events[0].kind, "sl");
});

ok("没到价时止盈止损不触发", () => {
  const a = createAccount();
  openPosition(a, "GC", 1, 1, 3800, { leverage: 10, tp: 3900, sl: 3700 });
  const events = markToMarket(a, { GC: 3850 });
  assert.equal(events.length, 0);
  assert.equal(a.positions.length, 1);
});

ok("点差：买一高半个点差、卖一低半个点差", () => {
  const gc = byId("GC"); // tick 0.1，点差 1 跳 → 半个 $0.05
  assert.equal(fillPrice(gc, 3800, 1), 3800.05);
  assert.equal(fillPrice(gc, 3800, -1), 3799.95);
  // 滑点按跳数叠加
  assert.equal(fillPrice(gc, 3800, 1, 2), 3800.25);
  assert.equal(+spreadCost(gc, 2).toFixed(2), 10); // 半跳 0.05 × 100 盎司 × 2 手 = $10
});

ok("手续费按品种不同，平今加收", () => {
  const gc = byId("GC");
  const es = byId("ES");
  assert.equal(commissionOf(gc, 1, 3800), 2.4);
  assert.equal(commissionOf(gc, 1, 3800, { isClose: true }), 2.4);
  assert.equal(commissionOf(gc, 1, 3800, { isClose: true, isToday: true }), 4.8);
  assert.equal(+commissionOf(es, 1, 7300, { isClose: true, isToday: true }).toFixed(2), 6.3); // 股指平今 3 倍
});

ok("比特币按名义价值万分之三收", () => {
  const btc = byId("BTC");
  assert.equal(+commissionOf(btc, 1, 48000).toFixed(2), 14.4);
});

ok("来回成本：黄金赚 1 跳还不够本", () => {
  const gc = byId("GC");
  const cost = roundTripCost(gc, 1, 3800, { isToday: true });
  assert.ok(cost > 10); // 2.4 + 4.8 + 5 = 12.2
  const oneTick = tickValue(gc, 1); // $10
  assert.ok(cost > oneTick, "来回成本应当大于一跳的盈亏");
});

ok("账户累计手续费会记账", () => {
  const a = createAccount();
  openPosition(a, "GC", 1, 1, 3800);
  assert.equal(+a.fees.toFixed(2), 2.4);
  closePosition(a, a.positions[0].id, 3810);
  assert.equal(+a.fees.toFixed(2), 7.2);
  assert.equal(+totals(a, { GC: 3810 }).fees.toFixed(2), 7.2);
});

console.log(`\n全部通过：${pass} 项`);
