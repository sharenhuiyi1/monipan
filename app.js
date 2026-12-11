// file: futures-sim/public/app.js — 模拟盘界面与交易流程
import {
  CONFIG,
  INSTRUMENTS,
  GROUPS,
  byId,
  createAccount,
  openPosition,
  closePosition,
  markToMarket,
  totals,
  liquidationPrice,
  openMargin,
  notional,
  unrealized,
  tickValue,
  marginRateOf,
  maxLeverage,
  rateForLeverage,
  fillPrice,
  commissionOf,
  roundTripCost,
  spreadCost,
} from "./engine.js";
import { drawChart, indexFromEvent } from "./chart.js";
import { AUTOPILOT_ORIGIN } from "./autopilot-host.mjs";

const KEY = "futures-sim-v2";
const POLL_MS = 2000;

const $ = (sel) => document.querySelector(sel);
const el = {
  equity: $("#equity"),
  equityPct: $("#equityPct"),
  cash: $("#cash"),
  frozen: $("#frozen"),
  unreal: $("#unreal"),
  risk: $("#risk"),
  cnyEquity: $("#cnyEquity"),
  status: $("#status"),
  banner: $("#banner"),
  toast: $("#toast"),
  filters: $("#filters"),
  grid: $("#marketGrid"),
  lots: $("#lots"),
  long: $("#longBtn"),
  short: $("#shortBtn"),
  calcNotional: $("#calcNotional"),
  calcMargin: $("#calcMargin"),
  calcFee: $("#calcFee"),
  calcTick: $("#calcTick"),
  calcLiq: $("#calcLiq"),
  calcFill: $("#calcFill"),
  calcRound: $("#calcRound"),
  calcBreakeven: $("#calcBreakeven"),
  fees: $("#fees"),
  levChips: $("#levChips"),
  levMax: $("#levMax"),
  tpInput: $("#tpInput"),
  slInput: $("#slInput"),
  instTip: $("#instTip"),
  tradeHint: $("#tradeHint"),
  posBody: $("#posTable tbody"),
  posEmpty: $("#posEmpty"),
  posCount: $("#posCount"),
  histBody: $("#histTable tbody"),
  histEmpty: $("#histEmpty"),
  histCount: $("#histCount"),
  closeAll: $("#closeAllBtn"),
  reset: $("#resetBtn"),
  nickInput: $("#nickInput"),
  boardBody: $("#boardTable tbody"),
  boardEmpty: $("#boardEmpty"),
  boardMeta: $("#boardMeta"),
  chart: $("#chart"),
  chartTitle: $("#chartTitle"),
  chartHint: $("#chartHint"),
  barBtns: $("#barBtns"),
  csPrice: $("#csPrice"),
  csChg: $("#csChg"),
  csRange: $("#csRange"),
  csPos: $("#csPos"),
  csPosWrap: $("#csPosWrap"),
  csLiqWrap: $("#csLiqWrap"),
  csLiq: $("#csLiq"),
  csPnlWrap: $("#csPnlWrap"),
  csPnl: $("#csPnl"),
  tfBtns: $("#tfBtns"),
};

const AUTOPILOT_LOCK = "monipan-server-owner-v1";
function serverOwned() {
  try { return Boolean(localStorage.getItem(AUTOPILOT_LOCK)); }
  catch { return false; }
}
function localTradeAllowed() {
  if (!serverOwned()) return true;
  toast("后台已接管。请在「后台策略」查看并管理持仓。");
  return false;
}
let acct = loadAccount();
let prices = {};
let usdCny = null;
let selected = "GC";
let filter = "全部";
let candles = [];
let playerId = null;
let nick = "";
let boardData = null;
let sourceBoard = null;
let managedBoard = [];
let managedSince = 0;
async function fetchManagedBoard() {
  if (!AUTOPILOT_ORIGIN || Date.now() - managedSince < 14000) return;
  managedSince = Date.now();
  try {
    const r = await fetch(AUTOPILOT_ORIGIN + "/leaderboard", {signal:AbortSignal.timeout(4000),cache:"no-store"});
    const j = r.ok ? await r.json() : null;
    if (!Array.isArray(j?.players)) return;
    managedBoard = j.players.filter(p => ["GPT", "DSH"].includes(p.name) && /^[\w-]{1,60}$/.test(p.id));
    if (sourceBoard) applyBoard(sourceBoard);
  } catch {
    managedBoard = managedBoard.map(p => ({...p,equity:null,unreal:null}));
    if (sourceBoard) applyBoard(sourceBoard);
  }
}
if (AUTOPILOT_ORIGIN) setInterval(fetchManagedBoard, 15000);
let tf = 5;
let hover = -1;
let bars = 60;
let lev = null; // null = 用品种默认保证金率
let lastTickPrices = {}; // 记录每次报价变化，用来估滑点
const volHistory = {}; // id -> 最近 20 次报价变动
let prevPrice = null;
let updatedAt = null;
let lastOkAt = null;
let timer = null;

function loadAccount() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (raw && Array.isArray(raw.positions) && Number.isFinite(raw.cash)) {
      return { ...createAccount(), ...raw, equityHistory: raw.equityHistory || [] };
    }
  } catch {
    /* 坏数据就重开一个 */
  }
  return createAccount();
}

function save() {
  if (serverOwned()) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...acct, equityHistory: acct.equityHistory.slice(-600) }));
  } catch {
    /* 配额满了就算了 */
  }
}

const money = (v, dp = 2) =>
  `${v >= 0 ? "" : "-"}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const signed = (v, dp = 2) =>
  `${v > 0 ? "+" : v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const px = (inst, v) => (Number.isFinite(v) ? v.toFixed(inst.decimals) : "—");
/** 引擎要的是 {id: 数字}，接口给的是 {id: {price,...}}，这里摊平 */
function numericPrices() {
  const out = {};
  for (const [id, q] of Object.entries(prices)) {
    if (q && q.ok !== false && Number.isFinite(q.price)) out[id] = q.price;
  }
  return out;
}

const priceOf = (id) => {
  const q = prices[id];
  return q && q.ok !== false && Number.isFinite(q.price) ? q.price : null;
};

function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.toast.classList.add("hidden"), 6500);
}

// ---------- 分类筛选 ----------
function renderFilters() {
  const chips = ["全部", ...GROUPS];
  el.filters.innerHTML = chips
    .map((g) => {
      const n = g === "全部" ? INSTRUMENTS.length : INSTRUMENTS.filter((i) => i.group === g).length;
      return `<button class="chip ${filter === g ? "on" : ""}" data-group="${g}" type="button">${g}<span>${n}</span></button>`;
    })
    .join("");
  for (const b of el.filters.querySelectorAll(".chip")) {
    b.addEventListener("click", () => {
      filter = b.dataset.group;
      renderFilters();
      renderMarket();
    });
  }
}

// ---------- 行情 ----------
function renderMarket() {
  const list = filter === "全部" ? INSTRUMENTS : INSTRUMENTS.filter((i) => i.group === filter);
  el.grid.innerHTML = list
    .map((inst) => {
      const q = prices[inst.id];
      const price = priceOf(inst.id);
      const ok = price != null;
      const ch = ok ? Number(q.changePct) : NaN;
      const chCls = Number.isFinite(ch) ? (ch >= 0 ? "pnl-up" : "pnl-down") : "";
      const when = q?.quoteTime ? q.quoteTime.slice(5) : "";
      return `
      <button class="mcard ${selected === inst.id ? "active" : ""}" data-inst="${inst.id}" type="button">
        <div class="mcard-top">
          <span class="nm">${inst.short}</span>
          <span class="grp">${inst.group}</span>
        </div>
        <div class="px">${ok ? px(inst, price) : "取不到"}<small>美元/${inst.unit}</small></div>
        <div class="ch ${chCls}">${Number.isFinite(ch) ? `${ch >= 0 ? "▲ +" : "▼ "}${ch.toFixed(2)}%` : "—"}</div>
        <div class="multi">1 手 = ${inst.multiplier.toLocaleString("en-US")} ${inst.unit} · 保证金 ${(marginRateOf(inst) * 100).toFixed(0)}%</div>
        <div class="when">${when}</div>
      </button>`;
    })
    .join("");

  for (const btn of el.grid.querySelectorAll(".mcard")) {
    btn.addEventListener("click", () => {
      selected = btn.dataset.inst;
      hover = -1;
      candles = [];
      prevPrice = null;
      renderMarket();
      renderTicket();
      renderChart();
      renderChartStatus(prices[selected]);
      fetchCandles();
    });
  }
}

/** 行情抖动越大，市价单越容易滑点：按最近报价变动幅度估概率 */
function slippageTicks(inst) {
  const h = volHistory[inst.id] || [];
  if (h.length < 5) return 0;
  const inTicks = h.slice(-12).map((d) => Math.abs(d) / inst.tick);
  const avg = inTicks.reduce((x, y) => x + y, 0) / inTicks.length;
  const p = Math.min(0.35, avg * 0.15);
  const r = Math.random();
  if (r < p * 0.25) return 2;
  if (r < p) return 1;
  return 0;
}

/** 输入框里可以是价格，也可以是 "2%" 这样的百分比；返回 {price|null, pct|null} */
function parseLevel(raw) {
  const s = String(raw || "").trim();
  if (!s) return { price: null, pct: null };
  if (s.endsWith("%")) {
    const v = Number(s.slice(0, -1));
    return Number.isFinite(v) && v > 0 ? { price: null, pct: v } : { price: null, pct: null };
  }
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? { price: v, pct: null } : { price: null, pct: null };
}

function renderLevChips(inst) {
  if (!inst) {
    el.levChips.innerHTML = "";
    el.levMax.textContent = "";
    return;
  }
  const maxLev = maxLeverage(inst);
  const presets = [1, 2, 3, 5, 10, 20].filter((x) => x <= maxLev);
  if (!presets.includes(maxLev)) presets.push(maxLev);
  if (lev == null || lev > maxLev) lev = null;
  el.levMax.textContent = `该品种最高 ${maxLev} 倍`;

  el.levChips.innerHTML =
    `<button class="levchip ${lev == null ? "on" : ""}" data-lev="0" type="button">默认</button>` +
    presets.map((x) => `<button class="levchip ${lev === x ? "on" : ""}" data-lev="${x}" type="button">${x}×</button>`).join("");

  for (const b of el.levChips.querySelectorAll(".levchip")) {
    b.addEventListener("click", () => {
      const v = Number(b.dataset.lev);
      lev = v === 0 ? null : v;
      renderLevChips(byId(selected));
      renderTicket();
    });
  }
}

function renderTicket() {
  const inst = selected ? byId(selected) : null;
  const lots = Math.max(1, Math.floor(Number(el.lots.value) || 1));
  const price = inst ? priceOf(inst.id) : null;

  if (!inst) {
    el.tradeHint.textContent = "先在行情里选一个品种";
    el.instTip.textContent = "做多＝你觉得会涨；做空＝你觉得会跌。两个方向都能赚，也都能亏。";
    el.long.disabled = el.short.disabled = true;
    for (const k of ["calcNotional", "calcMargin", "calcFee", "calcTick", "calcLiq"]) el[k].textContent = "—";
    return;
  }

  el.tradeHint.textContent = `${inst.name} · ${lots} 手`;
  renderLevChips(inst);
  el.instTip.textContent = `${inst.plain} ${inst.why}`;

  if (!Number.isFinite(price)) {
    el.long.disabled = el.short.disabled = true;
    for (const k of ["calcNotional", "calcMargin", "calcFee", "calcTick", "calcLiq"]) el[k].textContent = "等报价…";
    return;
  }

  const { lev: useLev, rate } = rateForLeverage(inst, lev);
  const margin = notional(inst, lots, price) * rate;
  const buffer = margin * (1 - CONFIG.maintainRatio);
  const move = buffer / (inst.multiplier * lots);

  el.long.disabled = el.short.disabled = false;
  el.calcNotional.textContent = money(notional(inst, lots, price));
  el.calcMargin.textContent = `${money(margin)}（${useLev.toFixed(useLev < 10 ? 1 : 0)}× · ${(rate * 100).toFixed(1)}%）`;
  el.calcFee.textContent = money(CONFIG.openFeePerLot * lots);
  el.calcTick.textContent = money(tickValue(inst, lots));
  el.calcLiq.textContent = `反向 ${move.toFixed(inst.decimals)}（约 ${((move / price) * 100).toFixed(2)}%）`;

  // 点差、手续费、来回成本
  const fillLong = fillPrice(inst, price, 1);
  const fillShort = fillPrice(inst, price, -1);
  el.calcFill.textContent = `买 ${fillLong.toFixed(inst.decimals)} / 卖 ${fillShort.toFixed(inst.decimals)}`;

  const round = roundTripCost(inst, lots, price, { isToday: true });
  el.calcRound.textContent = `${money(round)}（含平今加收）`;

  const oneTick = tickValue(inst, lots);
  const needTicks = oneTick > 0 ? round / oneTick : 0;
  el.calcBreakeven.textContent = needTicks > 0 ? `${needTicks.toFixed(1)} 跳（${money(round)}）` : "—";
  el.calcBreakeven.className = needTicks > 1 ? "pnl-down" : "";
}

// ---------- K 线 ----------
function chartPositions() {
  return acct.positions
    .filter((p) => p.instId === selected)
    .map((p) => ({ dir: p.dir, lots: p.lots, entry: p.entry, liq: liquidationPrice(p), tp: p.tp, sl: p.sl }));
}

function visibleCandles() {
  if (!bars || candles.length <= bars) return candles;
  return candles.slice(-bars);
}

function renderChart() {
  if (!el.chart) return;
  const inst = byId(selected);
  el.chartTitle.textContent = inst ? `${inst.short} · K 线` : "K 线图";
  drawChart(el.chart, {
    candles: visibleCandles(),
    decimals: inst ? inst.decimals : 2,
    price: priceOf(selected),
    positions: chartPositions(),
    hover: hover >= 0 ? { index: hover } : null,
    tf,
  });
}

function renderChartStatus(q) {
  const inst = byId(selected);
  const price = priceOf(selected);
  if (!inst || !Number.isFinite(price)) {
    el.csPrice.textContent = "—";
    return;
  }
  el.csPrice.textContent = price.toFixed(inst.decimals);
  if (prevPrice != null && price !== prevPrice && el.csPrice) {
    el.csPrice.classList.remove("flash-up", "flash-down");
    void el.csPrice.offsetWidth;
    el.csPrice.classList.add(price > prevPrice ? "flash-up" : "flash-down");
    setTimeout(() => el.csPrice.classList.remove("flash-up", "flash-down"), 400);
  }
  prevPrice = price;

  const ch = Number(q?.changePct);
  el.csChg.textContent = Number.isFinite(ch) ? `${ch >= 0 ? "▲ +" : "▼ "}${ch.toFixed(2)}%` : "";
  el.csChg.className = `cs-chg ${Number.isFinite(ch) ? (ch >= 0 ? "pnl-up" : "pnl-down") : ""}`;

  const hi = Number(q?.high);
  const lo = Number(q?.low);
  el.csRange.textContent = Number.isFinite(hi) && Number.isFinite(lo) ? `${lo.toFixed(inst.decimals)} – ${hi.toFixed(inst.decimals)}` : "—";

  const mine = acct.positions.filter((p) => p.instId === selected);
  if (!mine.length) {
    el.csPos.textContent = "无";
    el.csPos.className = "";
    el.csLiq.textContent = "—";
    el.csPnl.textContent = "—";
    el.csPnl.className = "";
    return;
  }

  const lots = mine.reduce((s, p) => s + p.lots, 0);
  const dir = mine[0].dir;
  el.csPos.textContent = `${dir > 0 ? "多" : "空"} ${lots} 手 @ ${mine[0].entry.toFixed(inst.decimals)}`;
  el.csPos.className = dir > 0 ? "pnl-up" : "pnl-down";

  const pnl = mine.reduce((s, p) => s + unrealized(p, price), 0);
  el.csPnl.textContent = signed(pnl);
  el.csPnl.className = pnl >= 0 ? "win" : "loss";

  const liq = Math.min(...mine.map((p) => liquidationPrice(p)));
  const dist = Math.abs(price - liq);
  el.csLiq.textContent = `${dist.toFixed(inst.decimals)}（${((dist / price) * 100).toFixed(2)}%）`;
  el.csLiq.className = (dist / price) * 100 < 1.2 ? "loss" : "";
}

async function fetchCandles() {
  try {
    const res = await fetch(`/api/candles?id=${encodeURIComponent(selected)}&tf=${tf}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    candles = Array.isArray(data.candles) ? data.candles : [];
    el.chartHint.textContent = candles.length
      ? `${tf} 分钟 · ${candles.length} 根 · 拖鼠标看单根数据`
      : "这根线还在攒，等一两分钟";
    renderChart();
  } catch {
    /* 下一轮再试 */
  }
}

// ---------- 玩家 / 排行榜 ----------
const PLAYER_KEY = "futures-sim-player";

function randomNick() {
  return `玩家${Math.floor(1000 + Math.random() * 9000)}`;
}

async function joinGame() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(PLAYER_KEY) || "null");
  } catch {
    saved = null;
  }
  nick = saved?.name || randomNick();
  el.nickInput.value = nick;
  if (serverOwned()) { playerId = saved?.id; return; }

  // 刷新页面时先复用旧身份，别在榜上多出一个重名的人
  if (saved?.id) {
    playerId = saved.id;
    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: playerId, name: nick, account: snapshot() }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok) {
          applyBoard(data.board);
          return;
        }
      }
    } catch {
      /* 落到下面重新加入 */
    }
    playerId = null;
  }

  try {
    const res = await fetch("/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: nick, account: snapshot() }),
    });
    const data = await res.json();
    if (data?.ok) {
      playerId = data.id;
      localStorage.setItem(PLAYER_KEY, JSON.stringify({ id: playerId, name: nick }));
      applyBoard(data.board);
    }
  } catch {
    /* 断网就下次再试 */
  }
}

function snapshot() {
  return {
    cash: acct.cash,
    initial: acct.initial,
    positions: acct.positions.map((p) => ({
      instId: p.instId,
      dir: p.dir,
      lots: p.lots,
      entry: p.entry,
      margin: p.margin,
    })),
  };
}

function applyBoard(data) {
  if (!data) return;
  sourceBoard = data;
  if (managedBoard.length) {
    const owned = new Set(managedBoard.map(p => p.id));
    const rows = [...(data.players || []).filter(p => !owned.has(p.id)), ...managedBoard.map(p => ({
      ...p, online:false, managed:true, pnlPct:p.equity == null ? null : 100*(p.equity / p.initial - 1),
      holds:(p.positions || []).filter(h => byId(h.instId)).map(h=>({i:h.instId,d:h.dir,l:h.lots})),
    }))].sort((a,b)=>(b.equity??-Infinity)-(a.equity??-Infinity));
    data={...data,total:rows.length,online:rows.filter(x=>x.online).length,
      players:rows.map((x,i)=>({...x,rank:x.equity==null?"—":i+1}))};
  }
  boardData = data;
  const online = data.online || 0;
  const total = data.total || 0;
  el.boardMeta.textContent = `${online} 人在线 · 共 ${total} 人上榜`;
  const rows = (data.players || []).map((p) => {
    const me = p.id === playerId;
    const rankCls = p.rank <= 3 ? `rank-${p.rank}` : "";
    return `<tr class="${me ? "me" : ""}">
      <td class="${rankCls}">${p.rank}</td>
      <td>${p.name}${me ? "（我）" : ""}</td>
      <td><span class="dot ${p.online ? "" : "off"}"></span>${p.managed ? "后台托管" : p.online ? "在线" : "离开"}</td>
      <td>${p.equity==null ? "报价过期" : money(p.equity)}</td>
      <td class="${p.unreal >= 0 ? "pnl-up" : "pnl-down"}">${p.unreal==null ? "—" : signed(p.unreal)}</td>
      <td class="${p.pnlPct >= 0 ? "pnl-up" : "pnl-down"}">${p.pnlPct==null ? "—" : (p.pnlPct >= 0 ? "+" : "") + p.pnlPct.toFixed(2) + "%"}</td>
      <td class="holds">${(() => {
        const m = new Map();
        for (const h of p.holds || []) {
          const k = `${h.i}|${h.d}`;
          m.set(k, (m.get(k) || 0) + h.l);
        }
        if (!m.size) return '<span class="hint">空仓</span>';
        return [...m.entries()]
          .map(([k, lots]) => {
            const [iid, d] = k.split("|");
            const inst = byId(iid);
            const tag = inst ? inst.short : iid;
            const dir = Number(d) > 0 ? 1 : -1;
            return `<span class="hold ${dir > 0 ? "hold-long" : "hold-short"}">${tag} ${dir > 0 ? "多" : "空"} ${lots}</span>`;
          })
          .join("");
      })()}</td>
    </tr>`;
  });
  el.boardBody.innerHTML = rows.join("");
  el.boardEmpty.style.display = rows.length ? "none" : "block";
}

async function syncBoard() {
  if (serverOwned()) return;
  if (!playerId) return;
  try {
    const res = await fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: playerId, name: nick, account: snapshot() }),
    });
    const data = await res.json();
    if (data?.ok) applyBoard(data.board);
    else if (res.status === 404) {
      playerId = null;
      joinGame();
    }
  } catch {
    /* 下一轮再试 */
  }
}

// ---------- 账户 ----------
function renderAccount() {
  if (serverOwned()) {
    el.equity.textContent = "后台接管";
    el.equityPct.textContent = "旧快照，不再执行交易";
    return;
  }
  const t = totals(acct, numericPrices());
  el.equity.textContent = money(t.equity);
  el.equityPct.textContent = `${t.pnlPct >= 0 ? "+" : ""}${t.pnlPct.toFixed(2)}%`;
  el.equityPct.className = `acct-pct ${t.pnlPct >= 0 ? "pnl-up" : "pnl-down"}`;
  el.cash.textContent = money(t.available);
  el.frozen.textContent = money(t.frozen);
  el.unreal.textContent = signed(t.unreal);
  el.unreal.className = t.unreal >= 0 ? "pnl-up" : "pnl-down";
  el.risk.textContent = `${t.riskRatio.toFixed(0)}%`;
  if (el.fees) el.fees.textContent = money(t.fees || 0);
  el.risk.className = t.riskRatio > 80 ? "pnl-down" : "";
  el.cnyEquity.textContent = usdCny ? `≈ ¥${(t.equity * usdCny).toLocaleString("zh-CN", { maximumFractionDigits: 0 })}` : "";
}

// ---------- 持仓 ----------
function renderPositions() {
  const rows = acct.positions.map((p) => {
    const inst = byId(p.instId);
    const price = priceOf(p.instId);
    const u = Number.isFinite(price) ? unrealized(p, price) : null;
    const liq = liquidationPrice(p);
    return `<tr>
      <td>${inst.short}<span class="hint"> · ${inst.group}</span></td>
      <td class="${p.dir > 0 ? "dir-long" : "dir-short"}">${p.dir > 0 ? "做多" : "做空"}</td>
      <td>${p.lots}</td>
      <td>${px(inst, p.entry)}</td>
      <td>${px(inst, price)}</td>
      <td class="${u == null ? "" : u >= 0 ? "pnl-up" : "pnl-down"}">${u == null ? "—" : signed(u)}</td>
      <td>${money(p.margin)}<span class="hint"> ${p.leverage ? `${p.leverage.toFixed(p.leverage < 10 ? 1 : 0)}×` : "—"}</span></td>
      <td class="${p.tp ? "pnl-up" : "hint"}">${p.tp ? px(inst, p.tp) : "—"}</td>
      <td class="${p.sl ? "pnl-down" : "hint"}">${p.sl ? px(inst, p.sl) : "—"}</td>
      <td>${px(inst, liq)}</td>
      <td><button class="btn tiny" data-close="${p.id}" type="button">平仓</button></td>
    </tr>`;
  });

  el.posBody.innerHTML = rows.join("");
  el.posEmpty.style.display = rows.length ? "none" : "block";
  el.posCount.textContent = `${rows.length} 笔`;
  el.closeAll.disabled = rows.length === 0;

  for (const btn of el.posBody.querySelectorAll("[data-close]")) {
    btn.addEventListener("click", () => closeOne(acct.positions.find((p) => p.id === btn.dataset.close)));
  }
}

function renderHistory() {
  const rows = acct.closed.map((t) => {
    const inst = byId(t.instId);
    const when = new Date(t.closedAt).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    return `<tr>
      <td>${when}</td>
      <td>${inst.short}</td>
      <td class="${t.dir > 0 ? "dir-long" : "dir-short"}">${t.dir > 0 ? "做多" : "做空"}</td>
      <td>${t.lots}</td>
      <td>${px(inst, t.entry)}</td>
      <td>${px(inst, t.exit)}</td>
      <td class="${t.netPnl >= 0 ? "pnl-up" : "pnl-down"}">${signed(t.netPnl)}</td>
      <td class="hint">${t.reason}</td>
    </tr>`;
  });
  el.histBody.innerHTML = rows.join("");
  el.histEmpty.style.display = rows.length ? "none" : "block";
  el.histCount.textContent = `${rows.length} 笔`;
}

function renderAll() {
  renderFilters();
  renderMarket();
  renderTicket();
  renderAccount();
  renderPositions();
  renderHistory();
}

// ---------- 交易 ----------
function doOpen(dir) {
  if (!localTradeAllowed()) return;
  if (!selected) return;
  const lots = Math.max(1, Math.floor(Number(el.lots.value) || 1));
  const price = priceOf(selected);
  const inst = byId(selected);
  const slip = slippageTicks(inst);
  const fill = fillPrice(inst, price, dir > 0 ? 1 : -1, slip);
  const tpv = parseLevel(el.tpInput.value);
  const slv = parseLevel(el.slInput.value);
  const tp = tpv.pct != null ? fill * (1 + (dir * tpv.pct) / 100) : tpv.price;
  const sl = slv.pct != null ? fill * (1 - (dir * slv.pct) / 100) : slv.price;
  const r = openPosition(acct, selected, dir, lots, fill, { leverage: lev ?? undefined, tp, sl });
  if (!r.ok) {
    toast(r.error);
    return;
  }
  save();
  renderAll();
  syncBoard();
  const slipNote = slip ? `，滑了 ${slip} 跳` : "";
  toast(`已${dir > 0 ? "做多" : "做空"} ${inst.short} ${lots} 手，成交 ${px(inst, fill)}（点差${slipNote ? "" : "已计入"}${slipNote}）`);
}

function closeOne(pos) {
  if (!localTradeAllowed()) return;
  if (!pos) return;
  const inst = byId(pos.instId);
  const mid = priceOf(pos.instId);
  if (!Number.isFinite(mid)) {
    toast("价格还没取到");
    return;
  }
  const fill = fillPrice(inst, mid, pos.dir > 0 ? -1 : 1, slippageTicks(inst));
  const r = closePosition(acct, pos.id, fill);
  if (!r.ok) {
    toast(r.error);
    return;
  }
  save();
  renderAll();
  syncBoard();
  toast(`平仓 ${r.trade.instName} ${r.trade.lots} 手，净盈亏 ${signed(r.trade.netPnl)}`);
}

// ---------- 轮询 ----------
async function tick() {
  try {
    const res = await fetch("/api/quotes", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    prices = data.items || {};
    for (const [id, q] of Object.entries(prices)) {
      const p = q && q.ok !== false ? q.price : null;
      if (!Number.isFinite(p)) continue;
      const prev = lastTickPrices[id];
      if (Number.isFinite(prev) && prev !== p) {
        (volHistory[id] || (volHistory[id] = [])).push(p - prev);
        if (volHistory[id].length > 20) volHistory[id].shift();
      }
      lastTickPrices[id] = p;
    }
    usdCny = data.usdCny ?? usdCny;
    updatedAt = data.updatedAt;
    lastOkAt = Date.now();

    const events = serverOwned() ? [] : markToMarket(acct, numericPrices());
    if (events.length) {
      save();
      for (const e of events) {
        const t = e.trade;
        const tag = e.kind === "tp" ? "✅ 止盈" : e.kind === "sl" ? "🛑 止损" : "⚠ 爆仓";
        toast(`${tag}：${t.instName} ${t.dir > 0 ? "多" : "空"} ${t.lots} 手，净盈亏 ${signed(t.netPnl)}`);
      }
    }
    el.status.textContent = `已更新 ${new Date(updatedAt).toLocaleTimeString("zh-CN", { hour12: false })} · 每 2 秒`;
    el.status.className = "status live";
    el.banner.classList.add("hidden");
    renderAll();
    try { renderChart(); } catch (e) { console.warn("chart error", e); }
    renderChartStatus(prices[selected]);
    syncBoard();
    save();
    if (Array.isArray(data.warnings) && data.warnings.length) {
      el.banner.textContent = data.warnings.join("；");
      el.banner.classList.remove("hidden");
    }
  } catch (e) {
    const when = lastOkAt ? `${Math.round((Date.now() - lastOkAt) / 1000)} 秒前` : "还没成功过";
    el.status.textContent = `连接失败 · 上次成功 ${when}`;
    el.status.className = "status stale";
    el.banner.textContent = `行情服务没回话（${e.message}），持仓和资金不会动，恢复后自动接上。`;
    el.banner.classList.remove("hidden");
  }
}

// ---------- 事件 ----------
el.lots.addEventListener("input", renderTicket);
el.long.addEventListener("click", () => doOpen(1));
el.short.addEventListener("click", () => doOpen(-1));
el.closeAll.addEventListener("click", () => acct.positions.slice().forEach(closeOne));
el.reset.addEventListener("click", () => {
  if (!localTradeAllowed()) return;
  if (!confirm("重置账户会清空持仓和成交记录，回到 $100,000。确定吗？")) return;
  acct = createAccount();
  save();
  renderAll();
  toast("账户已重置为 $100,000");
});

for (const b of document.querySelectorAll("[data-lots]")) {
  b.addEventListener("click", () => {
    el.lots.value = String(Math.max(1, Math.floor(Number(el.lots.value) || 1) + Number(b.dataset.lots)));
    renderTicket();
  });
}

el.nickInput.addEventListener("change", () => {
  const v = el.nickInput.value.trim().slice(0, 12);
  nick = v || randomNick();
  el.nickInput.value = nick;
  try {
    localStorage.setItem(PLAYER_KEY, JSON.stringify({ id: playerId, name: nick }));
  } catch {
    /* ignore */
  }
  syncBoard();
});

for (const b of el.barBtns.querySelectorAll(".tfbtn")) {
  b.addEventListener("click", () => {
    bars = Number(b.dataset.bars);
    for (const x of el.barBtns.querySelectorAll(".tfbtn")) x.classList.toggle("on", x === b);
    renderChart();
  });
}

for (const b of el.tfBtns.querySelectorAll(".tfbtn")) {
  b.addEventListener("click", () => {
    tf = Number(b.dataset.tf);
    for (const x of el.tfBtns.querySelectorAll(".tfbtn")) x.classList.toggle("on", x === b);
    fetchCandles();
  });
}

el.chart.addEventListener("mousemove", (ev) => {
  const i = indexFromEvent(el.chart, ev, candles.length);
  if (i !== hover) {
    hover = i;
    renderChart();
  }
});
el.chart.addEventListener("mouseleave", () => {
  hover = -1;
  renderChart();
});
window.addEventListener("resize", () => renderChart());

renderAll();
joinGame();
fetchCandles();
tick();
timer = setInterval(tick, POLL_MS);
setInterval(fetchCandles, 2500);

