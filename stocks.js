// file: web/stocks.js — A股新手模拟（真实规则：T+1 / 涨跌停 / 佣金+印花税 / 100股整数倍）

const STOCKS = [
  { code: "sh601398", name: "工商银行", board: "主板", sector: "银行" },
  { code: "sz000001", name: "平安银行", board: "主板", sector: "银行" },
  { code: "sh601318", name: "中国平安", board: "主板", sector: "保险券商" },
  { code: "sh600030", name: "中信证券", board: "主板", sector: "保险券商" },
  { code: "sh601857", name: "中国石油", board: "主板", sector: "石油石化" },
  { code: "sh600028", name: "中国石化", board: "主板", sector: "石油石化" },
  { code: "sh601088", name: "中国神华", board: "主板", sector: "煤炭钢铁" },
  { code: "sh600010", name: "包钢股份", board: "主板", sector: "煤炭钢铁" },
  { code: "sh601668", name: "中国建筑", board: "主板", sector: "建筑地产" },
  { code: "sz000002", name: "万科A", board: "主板", sector: "建筑地产" },
  { code: "sh600585", name: "海螺水泥", board: "主板", sector: "建材" },
  { code: "sh600519", name: "贵州茅台", board: "主板", sector: "白酒食品" },
  { code: "sz000858", name: "五粮液", board: "主板", sector: "白酒食品" },
  { code: "sh600887", name: "伊利股份", board: "主板", sector: "白酒食品" },
  { code: "sz000333", name: "美的集团", board: "主板", sector: "家电" },
  { code: "sh600690", name: "海尔智家", board: "主板", sector: "家电" },
  { code: "sh600276", name: "恒瑞医药", board: "主板", sector: "医药" },
  { code: "sz000538", name: "云南白药", board: "主板", sector: "医药" },
  { code: "sz002594", name: "比亚迪", board: "主板", sector: "汽车" },
  { code: "sh600104", name: "上汽集团", board: "主板", sector: "汽车" },
  { code: "sh601012", name: "隆基绿能", board: "主板", sector: "新能源" },
  { code: "sh600031", name: "三一重工", board: "主板", sector: "机械" },
  { code: "sh601006", name: "大秦铁路", board: "主板", sector: "交通公用" },
  { code: "sh600900", name: "长江电力", board: "主板", sector: "交通公用" },
  { code: "sz300750", name: "宁德时代", board: "创业板", sector: "新能源", need: "2 年交易经验 + 10 万日均资产" },
  { code: "sh688981", name: "中芯国际", board: "科创板", sector: "半导体", need: "50 万资产 + 2 年交易经验" },
];
const INDEX_CODE = "sh000300";
const KEY = "monipan:stocks:v1";
const INIT_CASH = 50000;

const COMMISSION_RATE = 0.00025;
const COMMISSION_MIN = 5;
const STAMP_RATE = 0.0005; // 卖出印花税
const TRANSFER_RATE = 0.00001;

const $ = (s, r = document) => r.querySelector(s);
const money = (v) => `¥${Number(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

/** 按代码前缀判断板块与开户门槛 */
function classify(code) {
  const c = String(code || "").toLowerCase();
  const num = c.slice(2);
  if (/^(60|000|001|002|003)/.test(num)) return { board: "主板", need: null, ok: true };
  if (/^(300|301)/.test(num)) return { board: "创业板", need: "2 年经验 + 10 万日均", ok: false };
  if (/^(688|689)/.test(num)) return { board: "科创板", need: "50 万 + 2 年经验", ok: false };
  if (/^(8|4)/.test(num)) return { board: "北交所", need: "50 万 + 2 年经验", ok: false };
  return { board: "未知", need: "无法识别", ok: false };
}

/** 自动补交易所前缀 */
function normalizeCode(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return "";
  if (/^s[hz]\d{6}$/.test(v)) return v;
  if (/^\d{6}$/.test(v)) {
    if (/^(6)/.test(v)) return "sh" + v;
    if (/^(0|3)/.test(v)) return "sz" + v;
    if (/^(8|4)/.test(v)) return "bj" + v;
  }
  return "";
}

function limitRate(code) {
  return code.startsWith("sz30") || code.startsWith("sh688") ? 0.2 : 0.1;
}

function commission(amount) {
  return Math.max(COMMISSION_MIN, amount * COMMISSION_RATE);
}

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (raw && Number.isFinite(raw.cash)) return raw;
  } catch {}
  return { cash: INIT_CASH, positions: [], trades: [], day: new Date().toDateString(), baseIndex: null };
}

function saveState() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
}


// ---------- 股票排行榜（公共 MQTT，实时重算） ----------
const RELAY = "https://ntfy.sh";
const RELAY_TOPIC = "monipan-stock-v3";
const BOARD_TOPIC = "monipan/v2/stockboard/players";
const WATCH_TOPIC = "monipan/v2/stockboard/watchlist";
const WATCH_RELAY = "monipan-watch-v3";
const FUTURES_PLAYER_KEY = "futures-sim-player"; // 与期货页共用同一个身份
const players = new Map();
let mqttClient = null;

/** 读取和期货页一致的身份（昵称 + id）；没有就建一个并写回同一个 key */
function identity() {
  try {
    const raw = JSON.parse(localStorage.getItem(FUTURES_PLAYER_KEY) || "null");
    if (raw && raw.id && raw.name) return raw;
  } catch {}
  const fresh = {
    id: Math.random().toString(36).slice(2, 10),
    name: "玩家" + Math.floor(1000 + Math.random() * 9000),
  };
  try { localStorage.setItem(FUTURES_PLAYER_KEY, JSON.stringify(fresh)); } catch {}
  return fresh;
}

let myIdentity = identity();
let myBoardId = myIdentity.id;

function nameOf(code) {
  const fixed = STOCKS.find((s) => s.code === code);
  if (fixed) return fixed.name;
  const q = quotes[code];
  if (q && q.name) return q.name;
  return code;
}

function computePlayer(p) {
  let mv = 0;
  for (const pos of p.positions || []) {
    const x = quotes[pos.code];
    const price = x ? x.price : pos.avgCost;
    mv += price * pos.units;
  }
  const equity = (Number(p.cash) || 0) + mv;
  const initial = Number(p.initial) || INIT_CASH;
  return {
    id: p.id,
    name: p.name,
    equity,
    pnlPct: ((equity - initial) / initial) * 100,
    holdings: (p.positions || []).map((x) => ({ code: x.code, units: x.units })),
  };
}

function boardSnapshot() {
  const now = Date.now();
  for (const [id, p] of players) if (now - p.at > 30 * 60 * 1000) players.delete(id);
  const items = [...players.values()]
    .map((p) => ({ ...computePlayer(p), online: now - p.at < 15000 }))
    .sort((a, b) => b.equity - a.equity);
  items.forEach((it, i) => (it.rank = i + 1));
  return { online: items.filter((i) => i.online).length, total: items.length, players: items };
}

function publishWatch() {
  const payload = { id: myBoardId, name: nickname(), codes: state.watch.slice(), at: Date.now() };
  fetch(`${RELAY}/${WATCH_RELAY}`, { method: "POST", body: JSON.stringify({ kind: "watch", ...payload }) }).catch(() => {});
}

function publishStock() {
  const payload = {
    id: myBoardId,
    name: nickname(),
    cash: state.cash,
    initial: INIT_CASH,
    positions: state.positions.map((p) => ({ code: p.code, units: p.units, avgCost: p.avgCost })),
    at: Date.now(),
  };
  currentSnapshot = payload;
  players.set(myBoardId, payload);
  fetch(`${RELAY}/${RELAY_TOPIC}`, { method: "POST", body: JSON.stringify({ kind: "stock", ...payload }) }).catch(() => {});
}

let currentSnapshot = null;

function nickname() {
  // 每次广播都重新读，这样在期货页改了昵称，股票榜也跟着变
  const id = identity();
  if (id.id !== myBoardId) myBoardId = id.id;
  myIdentity = id;
  return id.name;
}

async function pollRelay() {
  for (const [topic, kind] of [[RELAY_TOPIC, "stock"], [WATCH_RELAY, "watch"]]) {
    try {
      const res = await fetch(`${RELAY}/${topic}/json?poll=1&since=15m`, { cache: "no-store" });
      if (!res.ok) continue;
      const text = await res.text();
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const env = JSON.parse(line);
          const p = JSON.parse(env.message);
          if (!p?.id) continue;
          if (p.kind === "watch" || kind === "watch") { if (p.codes) watchPlayers.set(p.id, p); }
          else if (p.id !== myBoardId) players.set(p.id, p);
        } catch {}
      }
    } catch {}
  }
}

async function connectStockBoard() {
  await pollRelay();
  clearInterval(stockPollTimer);
  stockPollTimer = setInterval(pollRelay, 20000);
}

let stockPollTimer = null;

let state = loadState();
if (!Array.isArray(state.watch)) state.watch = [];
const watchPlayers = new Map();
let quotes = {};
let selected = STOCKS[0].code;
let sector = "全部";
const SECTORS = ["全部", "银行", "保险券商", "石油石化", "煤炭钢铁", "建筑地产", "建材", "白酒食品", "家电", "医药", "汽车", "新能源", "机械", "交通公用"];
let candles = [];
let timer = null;

function rolloverDay() {
  const today = new Date().toDateString();
  if (state.day !== today) {
    state.day = today;
    for (const p of state.positions) p.locked = 0;
    state.dayStart = null;
    saveState();
  }
  if (!state.dayStart) {
    state.dayStart = { date: today, equity: equity() };
    saveState();
  }
}

/** 当日复盘数据 */
function dailyReview() {
  const today = new Date().toDateString();
  const trades = state.trades.filter((t) => new Date(t.t).toDateString() === today);
  let buyAmount = 0, sellAmount = 0, fees = 0, realized = 0;
  for (const t of trades) {
    fees += t.fee;
    if (t.side === "买入") buyAmount += t.price * t.units;
    else {
      sellAmount += t.price * t.units;
      const pos = state.positions.find((p) => p.code === t.code);
      const cost = pos ? pos.avgCost : t.price;
      realized += (t.price - cost) * t.units - t.fee;
    }
  }
  const startEq = state.dayStart ? state.dayStart.equity : INIT_CASH;
  const eq = equity();
  const myPct = ((eq - startEq) / startEq) * 100;
  const idx = quotes[INDEX_CODE];
  const idxPct = idx ? idx.changePct : 0;
  return { trades: trades.length, buyAmount, sellAmount, fees, realized, myPct, idxPct, excess: myPct - idxPct };
}

async function fetchQuotes() {
  const extra = new Set();
  for (const c of state.watch) if (c) extra.add(c);
  for (const p of watchPlayers.values()) for (const c of p.codes || []) if (c) extra.add(c);
  const codes = [...new Set([...STOCKS.map((s) => s.code), INDEX_CODE, ...extra])].join(",");
  const res = await fetch(`https://qt.gtimg.cn/q=${codes}&_=${Date.now()}`, { cache: "no-store" });
  const buf = new Uint8Array(await res.arrayBuffer());
  let text = "";
  for (let i = 0; i < buf.length; i++) text += String.fromCharCode(buf[i]);
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/v_(s[hz]\d+)="([^"]*)"/);
    if (!m) continue;
    const f = m[2].split("~");
    const price = Number(f[3]);
    if (!Number.isFinite(price) || price <= 0) continue;
    out[m[1]] = {
      name: f[1],
      price,
      prev: Number(f[4]),
      open: Number(f[5]),
      high: Number(f[33]) || null,
      low: Number(f[34]) || null,
      volume: Number(f[36]) || null,
      changePct: Number(f[32]),
      bid: Number(f[9]) || null,
      ask: Number(f[19]) || null,
      time: f[30],
    };
  }
  return out;
}

async function fetchCandles(code) {
  const res = await fetch(`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${code},m1,,240&_=${Date.now()}`, { cache: "no-store" });
  const j = await res.json();
  const rows = j?.data?.[code]?.m1 || [];
  return rows.map((r) => {
    const t = r[0];
    const ts = Date.parse(`${t.slice(0,4)}-${t.slice(4,6)}-${t.slice(6,8)}T${t.slice(8,10)}:${t.slice(10,12)}:00+08:00`);
    return [ts, Number(r[1]), Number(r[3]), Number(r[4]), Number(r[2]), Number(r[5]) || 0];
  }).filter((r) => r.every(Number.isFinite));
}

function metaOf(code) {
  const fixed = STOCKS.find((s) => s.code === code);
  if (fixed) return fixed;
  const cls = classify(code);
  return { code, name: nameOf(code), board: cls.board, need: cls.need };
}

function positionOf(code) {
  return state.positions.find((p) => p.code === code);
}

function equity() {
  let mv = 0;
  for (const p of state.positions) {
    const q = quotes[p.code];
    mv += (q ? q.price : p.avgCost) * p.units;
  }
  return state.cash + mv;
}

function totalCost(code, units, price, side) {
  const amount = units * price;
  const comm = commission(amount);
  const stamp = side === "sell" ? amount * STAMP_RATE : 0;
  const transfer = amount * TRANSFER_RATE;
  return { amount, comm, stamp, transfer, total: comm + stamp + transfer };
}

function buy(code, units) {
  const q = quotes[code];
  const meta = metaOf(code);
  if (meta?.need) return `${meta.name}属于${meta.board}，新开户买不了：需要 ${meta.need}。`;
  if (!q) return "行情没取到";
  if (units <= 0 || units % 100 !== 0) return "必须是 100 股的整数倍";
  const limitUp = Math.round(q.prev * (1 + limitRate(code)) * 100) / 100;
  if (q.price >= limitUp - 0.001) return "涨停价附近，买不进（模拟真实）";
  const c = totalCost(code, units, q.price, "buy");
  if (c.amount + c.total > state.cash) return `现金不够：需要 ${money(c.amount + c.total)}，可用 ${money(state.cash)}`;
  state.cash -= c.amount + c.total;
  const pos = positionOf(code);
  if (pos) {
    pos.avgCost = (pos.avgCost * pos.units + c.amount + c.total) / (pos.units + units);
    pos.units += units;
    pos.locked += units;
  } else {
    state.positions.push({ code, units, locked: units, avgCost: (c.amount + c.total) / units });
  }
  state.trades.unshift({ t: Date.now(), code, side: "买入", units, price: q.price, fee: c.total });
  saveState();
  return "";
}

function sell(code, units) {
  const q = quotes[code];
  const pos = positionOf(code);
  if (!q || !pos) return "没有持仓";
  const sellable = pos.units - (pos.locked || 0);
  if (units <= 0 || units % 100 !== 0) return "必须是 100 股的整数倍";
  if (units > sellable) return `T+1：今天买的 ${pos.locked} 股明天才能卖，现在最多可卖 ${sellable} 股`;
  const limitDown = Math.round(q.prev * (1 - limitRate(code)) * 100) / 100;
  if (q.price <= limitDown + 0.001) return "跌停价附近，卖不出（模拟真实）";
  const c = totalCost(code, units, q.price, "sell");
  state.cash += c.amount - c.total;
  pos.units -= units;
  if (pos.units === 0) state.positions = state.positions.filter((p) => p !== pos);
  state.trades.unshift({ t: Date.now(), code, side: "卖出", units, price: q.price, fee: c.total });
  saveState();
  return "";
}

function listOf() {
  return sector === "全部" ? STOCKS : STOCKS.filter((x) => x.sector === sector);
}

/** 只更新数字，不重建 DOM —— 这样打字不会被清空，也不卡 */

// ---------- 精细 K 线（5 分钟 + 成交量 + MA5/MA20 + 十字光标） ----------
function aggregate5m(rows) {
  const step = 5 * 60 * 1000;
  const out = [];
  let cur = null;
  for (const [t, o, h, l, c, v] of rows) {
    const key = Math.floor(t / step) * step;
    if (!cur || cur[0] !== key) {
      if (cur) out.push(cur);
      cur = [key, o, h, l, c, Number(v) || 0];
    } else {
      cur[2] = Math.max(cur[2], h);
      cur[3] = Math.min(cur[3], l);
      cur[4] = c;
      cur[5] += Number(v) || 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function ma(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

let hoverIdx = -1;

function drawStockChart(canvas, candles, avgCost) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 800;
  const h = canvas.clientHeight || 320;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const bars = aggregate5m(candles).slice(-72);
  if (bars.length < 3) {
    ctx.fillStyle = "#6b7c93";
    ctx.font = "12.5px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("正在加载今天的分时数据…", w / 2, h / 2);
    return;
  }

  const padL = 8, padR = 58, padT = 8, padB = 20;
  const volH = 52;
  const plotW = w - padL - padR;
  const priceH = h - padT - padB - volH - 8;

  let hi = -Infinity, lo = Infinity;
  for (const b of bars) { hi = Math.max(hi, b[2]); lo = Math.min(lo, b[3]); }
  if (avgCost) { hi = Math.max(hi, avgCost); lo = Math.min(lo, avgCost); }
  const span = hi - lo || 1;
  hi += span * 0.08; lo -= span * 0.08;

  const X = (i) => padL + ((i + 0.5) / bars.length) * plotW;
  const Y = (v) => padT + (1 - (v - lo) / (hi - lo)) * priceH;

  ctx.font = "11.5px -apple-system, PingFang SC, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) {
    const v = lo + ((hi - lo) * i) / 4;
    const y = Y(v);
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
    ctx.fillStyle = "#6b7c93";
    ctx.fillText(v.toFixed(2), padL + plotW + 6, y);
  }

  const slot = plotW / bars.length;
  const bw = Math.max(3, Math.min(13, slot * 0.68));
  bars.forEach((b, i) => {
    const [, o, hh, ll, c] = b;
    const up = c >= o;
    ctx.fillStyle = ctx.strokeStyle = up ? "#ff5a55" : "#25c187";
    ctx.beginPath(); ctx.moveTo(X(i), Y(hh)); ctx.lineTo(X(i), Y(ll)); ctx.lineWidth = 1; ctx.stroke();
    const y1 = Y(o), y2 = Y(c);
    ctx.fillRect(X(i) - bw / 2, Math.min(y1, y2), bw, Math.max(1.5, Math.abs(y2 - y1)));
  });

  const closes = bars.map((b) => b[4]);
  const m5 = ma(closes, 5), m20 = ma(closes, 20);
  const line = (arr, color, width) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    let started = false;
    arr.forEach((v, i) => {
      if (v == null) return;
      const x = X(i), y = Y(v);
      started ? ctx.lineTo(x, y) : (ctx.moveTo(x, y), (started = true));
    });
    ctx.stroke();
  };
  line(m5, "rgba(255,193,63,0.9)", 1.5);
  line(m20, "rgba(120,160,255,0.9)", 1.5);

  if (avgCost) {
    const y = Y(avgCost);
    ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = "#e0b13f"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke(); ctx.restore();
    ctx.fillStyle = "#e0b13f"; ctx.fillText(`成本 ${avgCost.toFixed(2)}`, padL + 3, y - 7);
  }

  const last = bars[bars.length - 1][4];
  if (Number.isFinite(last)) {
    const y = Y(last);
    ctx.save(); ctx.setLineDash([6, 5]); ctx.strokeStyle = "rgba(232,239,248,0.5)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke(); ctx.restore();
    ctx.fillStyle = "rgba(232,239,248,0.95)";
    ctx.fillRect(padL + plotW + 2, y - 9, 52, 18);
    ctx.fillStyle = "#0a0e14"; ctx.textAlign = "center";
    ctx.fillText(last.toFixed(2), padL + plotW + 28, y);
    ctx.textAlign = "left";
  }

  ctx.fillStyle = "#6b7c93"; ctx.textAlign = "center";
  const marks = 5;
  for (let i = 0; i < marks; i++) {
    const idx = Math.round((i * (bars.length - 1)) / (marks - 1));
    const t = new Date(bars[idx][0]);
    ctx.fillText(`${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`, X(idx), h - 8);
  }

  const volTop = padT + priceH + 8;
  const maxV = Math.max(...bars.map((b) => Number(b[5]) || 0), 1);
  bars.forEach((b, i) => {
    const v = Number(b[5]) || 0;
    const up = b[4] >= b[1];
    ctx.fillStyle = up ? "rgba(255,90,85,0.55)" : "rgba(37,193,135,0.55)";
    const bh = Math.max(1, (v / maxV) * (volH - 6));
    ctx.fillRect(X(i) - bw / 2, volTop + (volH - 6) - bh, bw, bh);
  });

  if (hoverIdx >= 0 && hoverIdx < bars.length) {
    const x = X(hoverIdx);
    ctx.strokeStyle = "rgba(255,255,255,0.25)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, volTop + volH - 6); ctx.stroke();
    const b = bars[hoverIdx];
    const t = new Date(b[0]);
    const label = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}  开 ${b[1].toFixed(2)}  高 ${b[2].toFixed(2)}  低 ${b[3].toFixed(2)}  收 ${b[4].toFixed(2)}`;
    ctx.font = "11.5px -apple-system, PingFang SC, sans-serif";
    const tw = ctx.measureText(label).width + 14;
    const bx = Math.min(Math.max(4, x - tw / 2), w - tw - 4);
    ctx.fillStyle = "rgba(10,14,20,0.94)"; ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.beginPath(); ctx.roundRect(bx, padT + 2, tw, 20, 6); ctx.fill(); ctx.stroke();
    ctx.fillStyle = "#c8d4e3"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText(label, bx + 7, padT + 12);
  }
}

function updateLive(root) {
  const q = quotes[selected];
  const pos = positionOf(selected);
  const idx = quotes[INDEX_CODE];
  const eq = equity();
  const myPct = ((eq - INIT_CASH) / INIT_CASH) * 100;

  root.querySelectorAll(".sk-row").forEach((row) => {
    const code = row.dataset.code;
    const x = quotes[code];
    const pxEl = row.querySelector(".sk-px");
    const chEl = row.querySelector(".sk-ch");
    if (!x || !pxEl) return;
    pxEl.textContent = x.price.toFixed(2);
    pxEl.className = `sk-px ${x.changePct >= 0 ? "up" : "down"}`;
    if (chEl) {
      chEl.textContent = pct(x.changePct);
      chEl.className = `sk-ch ${x.changePct >= 0 ? "up" : "down"}`;
    }
  });

  root.querySelectorAll(".sk-wchip").forEach((chip) => {
    const code = chip.dataset.code;
    const x = quotes[code];
    const pxEl = chip.querySelector(".sk-wp");
    if (!x || !pxEl) return;
    pxEl.innerHTML = `${x.price.toFixed(2)} <small>${pct(x.changePct)}</small>`;
    pxEl.className = `sk-wp ${x.changePct >= 0 ? "up" : "down"}`;
  });

  if (q) {
    const set = (id, text, cls) => {
      const el = root.querySelector(`#${id}`);
      if (!el) return;
      el.textContent = text;
      if (cls) el.className = cls;
    };
    set("dPx", q.price.toFixed(2), `sk-dpx ${q.changePct >= 0 ? "up" : "down"}`);
    const chg = root.querySelector("#dChg");
    if (chg) {
      chg.textContent = pct(q.changePct);
      chg.className = q.changePct >= 0 ? "up" : "down";
    }
    set("dPrev", `昨收 ${q.prev.toFixed(2)}`);
    set("dOpen", `今开 ${q.open.toFixed(2)}`);
    set("dHigh", `最高 ${q.high ? q.high.toFixed(2) : "—"}`);
    set("dLow", `最低 ${q.low ? q.low.toFixed(2) : "—"}`);
    set("dBid", `买一 ${q.bid ? q.bid.toFixed(2) : "—"}`);
    set("dAsk", `卖一 ${q.ask ? q.ask.toFixed(2) : "—"}`);
  }

  const aEq = root.querySelector("#aEquity");
  if (aEq) aEq.textContent = `账户 ${money(eq)}`;
  const aCash = root.querySelector("#aCash");
  if (aCash) aCash.textContent = `可用 ${money(state.cash)}`;
  const aPnl = root.querySelector("#aPnl");
  if (aPnl) {
    aPnl.textContent = pct(myPct);
    aPnl.className = myPct >= 0 ? "up" : "down";
  }
  const aIdx = root.querySelector("#aIdx");
  if (aIdx && idx) {
    aIdx.textContent = `${pct(idx.changePct)}（超额 ${pct(myPct - idx.changePct)}）`;
    aIdx.className = idx.changePct >= 0 ? "up" : "down";
  }

  root.querySelectorAll("tr[data-pos]").forEach((tr) => {
    const code = tr.dataset.pos;
    const p = positionOf(code);
    const x = quotes[code];
    if (!p || !x) return;
    const pnl = (x.price - p.avgCost) * p.units;
    const pctv = ((x.price - p.avgCost) / p.avgCost) * 100;
    const cellPx = tr.querySelector("[data-f=price]");
    const cellPnl = tr.querySelector("[data-f=pnl]");
    const cellPct = tr.querySelector("[data-f=pct]");
    if (cellPx) cellPx.textContent = x.price.toFixed(2);
    if (cellPnl) {
      cellPnl.textContent = `${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}`;
      cellPnl.className = pnl >= 0 ? "up" : "down";
    }
    if (cellPct) {
      cellPct.textContent = pct(pctv);
      cellPct.className = pnl >= 0 ? "up" : "down";
    }
  });
}

function render(root) {
  const q = quotes[selected];
  const pos = positionOf(selected);
  const idx = quotes[INDEX_CODE];
  const myEq = equity();
  const myPct = (myEq - INIT_CASH) / INIT_CASH * 100;
  const idxPct = idx ? idx.changePct : 0;
  const meta = metaOf(selected);

  const wInput = root.querySelector("#skWatchInput");
  const keepVal = wInput ? wInput.value : "";
  const keepFocus = wInput && document.activeElement === wInput;

  const listRows = listOf().map((s) => {
    const x = quotes[s.code];
    const chg = x ? x.changePct : 0;
    return `<div class="sk-row ${s.code === selected ? "on" : ""}" data-code="${s.code}">
      <div class="sk-nm">${s.name}${s.need ? ' <span class="sk-lock">🔒</span>' : ""}
        <small>${s.code.slice(2)} · ${s.sector}</small></div>
      <div class="sk-px ${chg >= 0 ? "up" : "down"}">${x ? x.price.toFixed(2) : "—"}</div>
      <div class="sk-ch ${chg >= 0 ? "up" : "down"}">${x ? pct(chg) : "—"}</div>
    </div>`;
  }).join("");

  const posRows = state.positions.map((p) => {
    const x = quotes[p.code];
    const price = x ? x.price : p.avgCost;
    const pnl = (price - p.avgCost) * p.units;
    const pctv = ((price - p.avgCost) / p.avgCost) * 100;
    const sellable = p.units - (p.locked || 0);
    return `<tr data-pos="${p.code}">
      <td>${nameOf(p.code)}</td>
      <td>${p.units}</td>
      <td class="${p.locked ? "locked" : ""}">${sellable}</td>
      <td>${p.avgCost.toFixed(2)}</td>
      <td data-f="price">${price.toFixed(2)}</td>
      <td data-f="pnl" class="${pnl >= 0 ? "up" : "down"}">${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}</td>
      <td data-f="pct" class="${pnl >= 0 ? "up" : "down"}">${pct(pctv)}</td>
    </tr>`;
  }).join("");

  const tradeRows = state.trades.slice(0, 12).map((t) => {
    const d = new Date(t.t);
    return `<tr><td>${d.toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
      <td>${nameOf(t.code)}</td>
      <td class="${t.side === "买入" ? "up" : "down"}">${t.side}</td>
      <td>${t.units}</td><td>${t.price.toFixed(2)}</td><td>${t.fee.toFixed(2)}</td></tr>`;
  }).join("");

  root.innerHTML = `
    <div class="sk-head">
      <div class="sk-title">股票模拟 · A股（真实规则）<span class="sk-me">当前身份：${nickname()}</span></div>
      <div class="sk-close" id="skClose">✕ 返回期货</div>
    </div>

    <div class="sk-watch">
      <div class="sk-whead">
        <span>大家的自选池</span>
        <span class="sk-win"><input id="skWatchInput" placeholder="输代码，如 600519" value="${keepVal}" /><button id="skWatchAdd" class="btn tiny" type="button">加入</button></span>
      </div>
      <div class="sk-wlist">${(() => {
        const merged = new Map();
        for (const [id, p] of watchPlayers) for (const c of p.codes || []) {
          if (!merged.has(c)) merged.set(c, []);
          merged.get(c).push(p.name);
        }
        for (const c of state.watch) {
          if (!merged.has(c)) merged.set(c, []);
          if (!merged.get(c).includes(nickname())) merged.get(c).push(nickname());
        }
        if (!merged.size) return '<span class="hint">还没有人加自选。输个代码试试，比如 600519。</span>';
        return [...merged.entries()].map(([c, owners]) => {
          const x = quotes[c];
          const cls = classify(c);
          const chg = x ? x.changePct : 0;
          return `<div class="sk-wchip ${c === selected ? "on" : ""}" data-code="${c}">
            <div class="sk-wn">${nameOf(c)}${cls.ok ? "" : " 🔒"}</div>
            <div class="sk-wp ${chg >= 0 ? "up" : "down"}">${x ? x.price.toFixed(2) : "—"} <small>${x ? pct(chg) : ""}</small></div>
            <div class="sk-wo">${cls.board}${cls.need ? "·需" + cls.need : "·可买"} · ${[...new Set(owners)].join("、")}</div>
          </div>`;
        }).join("");
      })()}</div>
    </div>

    <div class="sk-sectors">${SECTORS.map((x) => `<button class="sk-sec ${x === sector ? "on" : ""}" data-sec="${x}" type="button">${x}</button>`).join("")}</div>

    <div class="sk-body">
      <div class="sk-list">${listRows}</div>
      <div class="sk-main">
        <div class="sk-detail">
          <div class="sk-dname">${meta.name}
            ${meta.need ? `<span class="sk-need">🔒 ${meta.board} · 需 ${meta.need}，新开户不能买</span>` : ""}</div>
          <div class="sk-dpx ${q && q.changePct >= 0 ? "up" : "down"}" id="dPx">${q ? q.price.toFixed(2) : "—"}
            <span id="dChg" class="${q && q.changePct >= 0 ? "up" : "down"}">${q ? pct(q.changePct) : ""}</span></div>
          <div class="sk-grid">
            <span id="dPrev">昨收 ${q ? q.prev.toFixed(2) : "—"}</span>
            <span id="dOpen">今开 ${q ? q.open.toFixed(2) : "—"}</span>
            <span id="dHigh">最高 ${q && q.high ? q.high.toFixed(2) : "—"}</span>
            <span id="dLow">最低 ${q && q.low ? q.low.toFixed(2) : "—"}</span>
            <span id="dBid">买一 ${q && q.bid ? q.bid.toFixed(2) : "—"}</span>
            <span id="dAsk">卖一 ${q && q.ask ? q.ask.toFixed(2) : "—"}</span>
          </div>
        </div>
        <div class="sk-chart"><canvas id="skChart" style="height:360px;width:100%"></canvas></div>
        <div class="sk-order">
          <div class="sk-acc">
            <span id="aEquity">账户 ${money(myEq)}</span>
            <span id="aCash">可用 ${money(state.cash)}</span>
            <span>收益 <b id="aPnl" class="${myPct >= 0 ? "up" : "down"}">${pct(myPct)}</b></span>
            <span>沪深300 <b id="aIdx" class="${idxPct >= 0 ? "up" : "down"}">${pct(idxPct)}（超额 ${pct(myPct - idxPct)}）</b></span>
          </div>
          <div class="sk-trade">
            <label>数量（100 股整数倍）<input id="skUnits" type="number" min="100" step="100" value="100" /></label>
            <div class="sk-cost" id="skCost">—</div>
            <div class="sk-btns">
              <button id="skBuy" class="btn long" type="button">买入</button>
              <button id="skSell" class="btn short" type="button">卖出</button>
            </div>
            <p class="sk-hint" id="skHint">${pos ? `持有 ${pos.units} 股，可卖 ${pos.units - (pos.locked || 0)} 股（T+1 锁定 ${pos.locked || 0} 股）` : "当前未持有"}</p>
          </div>
        </div>
      </div>
    </div>

    <div class="sk-tables">
      <div class="sk-tbl">
        <h3>持仓</h3>
        <table><thead><tr><th>股票</th><th>股数</th><th>可卖</th><th>成本</th><th>现价</th><th>盈亏</th><th>比例</th></tr></thead>
        <tbody>${posRows || '<tr><td colspan="7" class="hint">还没有持仓</td></tr>'}</tbody></table>
      </div>
      <div class="sk-tbl">
        <h3>成交记录</h3>
        <table><thead><tr><th>时间</th><th>股票</th><th>方向</th><th>股数</th><th>价格</th><th>费用</th></tr></thead>
        <tbody>${tradeRows || '<tr><td colspan="6" class="hint">还没有成交</td></tr>'}</tbody></table>
      </div>
    </div>

    <div class="sk-tbl sk-review">
      <h3>今日复盘</h3>
      ${(() => {
        const r = dailyReview();
        return `<div class="sk-rgrid">
          <div><span>今日收益</span><b class="${r.myPct >= 0 ? "up" : "down"}">${pct(r.myPct)}</b></div>
          <div><span>沪深300</span><b class="${r.idxPct >= 0 ? "up" : "down"}">${pct(r.idxPct)}</b></div>
          <div><span>超额</span><b class="${r.excess >= 0 ? "up" : "down"}">${pct(r.excess)}</b></div>
          <div><span>交易笔数</span><b>${r.trades}</b></div>
          <div><span>买入金额</span><b>${money(r.buyAmount)}</b></div>
          <div><span>卖出金额</span><b>${money(r.sellAmount)}</b></div>
          <div><span>手续费合计</span><b>${money(r.fees)}</b></div>
          <div><span>已实现盈亏</span><b class="${r.realized >= 0 ? "up" : "down"}">${r.realized >= 0 ? "+" : ""}${r.realized.toFixed(2)}</b></div>
        </div>`;
      })()}
    </div>

    <div class="sk-tbl sk-board">
      <h3>股票排行榜（实时）</h3>
      <table><thead><tr><th>名次</th><th>玩家</th><th>状态</th><th>总资产</th><th>收益率</th><th>持仓</th></tr></thead>
      <tbody>${(() => {
        const bs = boardSnapshot();
        if (!bs.players.length) return '<tr><td colspan="6" class="hint">还没有人上榜</td></tr>';
        return bs.players.map((p) => `<tr class="${p.id === myBoardId ? "me" : ""}">
          <td>${p.rank}</td>
          <td>${p.name}${p.id === myBoardId ? "（我）" : ""}</td>
          <td>${p.online ? "在线" : "离开"}</td>
          <td>${money(p.equity)}</td>
          <td class="${p.pnlPct >= 0 ? "up" : "down"}">${pct(p.pnlPct)}</td>
          <td class="sk-holds">${(p.holdings || []).length
            ? p.holdings.map((h) => `<span class="hold hold-long">${nameOf(h.code)} ${h.units}</span>`).join("")
            : '<span class="hint">空仓</span>'}</td>
        </tr>`).join("");
      })()}</tbody></table>
    </div>

    <p class="sk-foot">规则：T+1 当日买入不可卖 · 涨跌停价无法成交 · 佣金万 2.5（最低 5 元）· 卖出印花税 0.05% · 100 股整数倍 · 无杠杆无做空</p>
  `;

  // 图表
  const cv = $("#skChart", root);
  if (cv) { try { drawStockChart(cv, candles, pos ? pos.avgCost : null); } catch (e) { console.warn("stock chart error", e); } }

  // 事件
  const unitsEl = $("#skUnits", root);
  const costEl = $("#skCost", root);
  const updCost = () => {
    const q2 = quotes[selected];
    if (!q2) return (costEl.textContent = "—");
    const u = Math.max(0, Number(unitsEl.value) || 0);
    const c = totalCost(selected, u, q2.price, "buy");
    const cs = totalCost(selected, u, q2.price, "sell");
    costEl.innerHTML = `买：成交 ${money(c.amount)} + 费用 ${money(c.total)} ＝ <b>${money(c.amount + c.total)}</b><br>
      卖：成交 ${money(cs.amount)} − 费用 ${money(cs.total)}（含印花税 ${money(cs.stamp)}）＝ <b>${money(cs.amount - cs.total)}</b>`;
  };
  unitsEl.addEventListener("input", updCost);
  updCost();

  root.querySelectorAll(".sk-sec").forEach((el) => {
    el.addEventListener("click", () => {
      sector = el.dataset.sec;
      render(root);
    });
  });

  const wIn = $("#skWatchInput", root);
  $("#skWatchAdd", root)?.addEventListener("click", () => {
    const code = normalizeCode(wIn.value);
    if (!code) return ((wIn.value = ""), (wIn.placeholder = "代码不对，试试 600519"));
    if (!state.watch.includes(code)) state.watch.push(code);
    saveState();
    publishWatch();
    selected = code;
    refreshChart();
    render(root);
  });

  root.querySelectorAll(".sk-wchip").forEach((el) => {
    el.addEventListener("click", () => {
      selected = el.dataset.code;
      candles = [];
      refreshChart();
      render(root);
    });
  });

  root.querySelectorAll(".sk-row").forEach((el) => {
    el.addEventListener("click", () => {
      selected = el.dataset.code;
      candles = [];
      refreshChart();
      render(root);
    });
  });

  $("#skBuy", root).addEventListener("click", () => {
    const err = buy(selected, Math.max(0, Number(unitsEl.value) || 0));
    render(root);
    $("#skHint", root).textContent = err || "买入成功（今天买的明天才能卖）";
  });
  $("#skSell", root).addEventListener("click", () => {
    const err = sell(selected, Math.max(0, Number(unitsEl.value) || 0));
    render(root);
    $("#skHint", root).textContent = err || "卖出成功";
  });
  $("#skClose", root).addEventListener("click", () => closeStocks());

  if (keepFocus) {
    const again = $("#skWatchInput", root);
    if (again) {
      again.focus();
      again.value = keepVal;
    }
  }
}

async function tick() {
  try {
    quotes = await fetchQuotes();
    rolloverDay();
    publishStock();
    publishWatch();
    if (rootEl) updateLive(rootEl);
  } catch {
    /* 下一轮 */
  }
}

let rootEl = null;

async function refreshChart() {
  try {
    candles = await fetchCandles(selected);
    if (rootEl) render(rootEl);
  } catch {
    /* 忽略 */
  }
}

export async function openStocks() {
  let host = document.getElementById("stockView");
  if (!host) {
    host = document.createElement("div");
    host.id = "stockView";
    host.className = "stock-view";
    document.body.appendChild(host);
  }
  host.classList.remove("hidden");
  rootEl = host;
  quotes = await fetchQuotes().catch(() => ({}));
  render(host);
  await refreshChart();
  await connectStockBoard();
  publishStock();
  clearInterval(timer);
  timer = setInterval(tick, 3000);
  setInterval(refreshChart, 30000);
}

export function closeStocks() {
  const host = document.getElementById("stockView");
  if (host) host.classList.add("hidden");
  rootEl = null;
  clearInterval(timer);
}
