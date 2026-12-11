// file: web/net.js — 纯前端数据层：行情直连腾讯/OKX，K 线本地累积，排行榜走公共 MQTT
// 作用：把原来 /api/* 的四个接口在浏览器里实现出来，服务端不需要了。
import { INSTRUMENTS, byId, totals } from "./engine.js";

/** 静态版只覆盖美元计价品种，汇率折算因子恒为 1 */
const usdFactor = () => 1;

const TX = "https://qt.gtimg.cn/q=";
const OKX = "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT";

/** 腾讯只覆盖这些品种，剩下的在云端版里隐藏 */
export const TX_CODES = {
  GC: "hf_GC", SI: "hf_SI", CL: "hf_CL", NG: "hf_NG", HG: "hf_HG", ES: "hf_ES",
  C: "hf_C", S: "hf_S", W: "hf_W", OIL: "hf_OIL",
  NDX: "usNDX", DJI: "usDJI", VIX: "usVIX",
  HSI: "hkHSI", HSCEI: "hkHSCEI", HSTECH: "hkHSTECH",
  AAPL: "usAAPL", NVDA: "usNVDA", TSLA: "usTSLA", AMZN: "usAMZN", META: "usMETA",
};
const OKX_IDS = { BTC: "BTC-USDT", ETH: "ETH-USDT", SOL: "SOL-USDT" };

export const SUPPORTED = INSTRUMENTS.filter((i) => OKX_IDS[i.id] || TX_CODES[i.id]);

// ---------- 行情 ----------
function parseTxRow(id, raw) {
  const f = raw.split(",");
  const price = Number(f[0]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const prev = Number(f[7]);
  return {
    ok: true,
    price,
    prev: Number.isFinite(prev) && prev > 0 ? prev : null,
    changePct: Number(f[1]) || (Number.isFinite(prev) && prev ? ((price - prev) / prev) * 100 : null),
    high: Number(f[4]) || null,
    low: Number(f[5]) || null,
    quoteTime: `${f[12] || ""} ${f[6] || ""}`.trim(),
  };
}

const TX_HOSTS = ["https://qt.gtimg.cn/q=", "https://sqt.gtimg.cn/q=", "https://qt.gtimg.cn/q="];

async function txFetch(list) {
  let lastErr = null;
  for (const host of TX_HOSTS) {
    try {
      const res = await fetch(host + list + "&_=" + Date.now(), { mode: "cors", cache: "no-store" });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      let text = "";
      for (let i = 0; i < buf.length; i++) text += String.fromCharCode(buf[i]);
      if (text.includes("v_hf_") || text.includes("v_us") || text.includes("v_hk")) return text;
      lastErr = new Error("返回内容为空");
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("所有行情主机都没回话");
}

async function txQuotes() {
  const list = SUPPORTED.filter((i) => TX_CODES[i.id]).map((i) => TX_CODES[i.id]).join(",");
  const text = await txFetch(list);
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/v_(hf_[A-Z]+|us[A-Z]+|hk[A-Z]+)="([^"]*)"/);
    if (m && m[2]) out[m[1].slice(m[1].startsWith("hf_") ? 3 : 2)] = m[2];
  }
  return out;
}

/** 美股/港股格式：0状态 1名称 2代码 3现价 4昨收 5今开 */
function parseUsRow(raw) {
  const f = raw.split("~");
  const price = Number(f[3]);
  const prev = Number(f[4]);
  if (!Number.isFinite(price) || price <= 0) return null;
  return {
    ok: true,
    price,
    prev: Number.isFinite(prev) && prev > 0 ? prev : null,
    changePct: Number.isFinite(prev) && prev > 0 ? ((price - prev) / prev) * 100 : null,
    high: null,
    low: null,
    quoteTime: "实时",
  };
}

const GATE_PAIRS = { BTC: "BTC_USDT", ETH: "ETH_USDT", SOL: "SOL_USDT" };

const cryptoCache = { at: 0, data: new Map() };

async function gateQuote(pair) {
  const res = await fetch(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${pair}`, { mode: "cors" });
  const j = await res.json();
  const d = Array.isArray(j) ? j[0] : null;
  if (!d) return null;
  const price = Number(d.last);
  if (!Number.isFinite(price)) return null;
  const pct = Number(d.change_percentage);
  return {
    ok: true,
    price,
    prev: Number.isFinite(pct) && pct !== -100 ? price / (1 + pct / 100) : null,
    changePct: Number.isFinite(pct) ? pct : null,
    high: Number(d.high_24h) || null,
    low: Number(d.low_24h) || null,
    quoteTime: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    source: "Gate.io",
  };
}

async function gateCandles(pair, limit = 300) {
  const res = await fetch(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${pair}&interval=1m&limit=${limit}`, { mode: "cors" });
  const rows = await res.json();
  if (!Array.isArray(rows)) return [];
  // [ts, quoteVol, close, high, low, open, baseVol, closed]
  return rows
    .map((r) => [Number(r[0]) * 1000, Number(r[5]), Number(r[3]), Number(r[4]), Number(r[2])])
    .filter((r) => r.every(Number.isFinite))
    .sort((a, b) => a[0] - b[0]);
}

async function okxQuote(instId = "BTC-USDT") {
  const res = await fetch(`https://www.okx.com/api/v5/market/ticker?instId=${instId}`, { mode: "cors" });
  const j = await res.json();
  const d = j?.data?.[0];
  if (!d) return null;
  const price = Number(d.last);
  const open = Number(d.open24h);
  return {
    ok: true,
    price,
    prev: Number.isFinite(open) ? open : null,
    changePct: Number.isFinite(open) && open ? ((price - open) / open) * 100 : null,
    high: Number(d.high24h) || null,
    low: Number(d.low24h) || null,
    quoteTime: new Date(Number(d.ts)).toISOString().slice(11, 16) + " UTC",
  };
}

let usdCny = 7.1;

// ---------- K 线（浏览器里自己攒） ----------
const buckets = new Map(); // id -> Map(minute -> {o,h,l,c})

function bucketOf(id) {
  let m = buckets.get(id);
  if (!m) {
    m = new Map();
    buckets.set(id, m);
  }
  return m;
}

function pushPrice(id, price, ts = Date.now()) {
  if (!Number.isFinite(price) || price <= 0) return;
  const minute = Math.floor(ts / 60000) * 60000;
  const m = bucketOf(id);
  const b = m.get(minute);
  if (b) {
    b.c = price;
    b.h = Math.max(b.h, price);
    b.l = Math.min(b.l, price);
  } else {
    m.set(minute, { o: price, h: price, l: price, c: price });
    if (m.size > 480) m.delete(m.keys().next().value);
  }
}

function aggregate(rows, tf) {
  if (tf <= 1) return rows;
  const step = tf * 60000;
  const out = [];
  let cur = null;
  for (const [t, o, h, l, c] of rows) {
    const key = Math.floor(t / step) * step;
    if (!cur || cur[0] !== key) {
      if (cur) out.push(cur);
      cur = [key, o, h, l, c];
    } else {
      cur[2] = Math.max(cur[2], h);
      cur[3] = Math.min(cur[3], l);
      cur[4] = c;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function candleRows(id) {
  const m = buckets.get(id);
  if (!m) return [];
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([t, b]) => [t, b.o, b.h, b.l, b.c]);
}


// ---------- 历史 K 线种子（能拿到就补，拿不到就慢慢攒） ----------
const EM_IDS = { GC: "101.GC00Y", SI: "101.SI00Y" };
const seededIds = new Set();

async function seedGate(id) {
  const pair = GATE_PAIRS[id];
  if (!pair) return;
  const rows = await gateCandles(pair).catch(() => []);
  if (!rows.length) return;
  const m = bucketOf(id);
  for (const [t, o, h, l, c] of rows) m.set(Math.floor(t / 60000) * 60000, { o, h, l, c });
}

async function seedOkx(id) {
  const code = OKX_IDS[id];
  if (!code) return;
  const res = await fetch(`https://www.okx.com/api/v5/market/candles?instId=${code}&bar=1m&limit=300`);
  const j = await res.json();
  const rows = j?.data;
  if (!Array.isArray(rows)) return;
  const m = bucketOf(id);
  for (const r of rows) {
    const t = Math.floor(Number(r[0]) / 60000) * 60000;
    const o = Number(r[1]), h = Number(r[2]), l = Number(r[3]), c = Number(r[4]);
    if ([o, h, l, c].every(Number.isFinite)) m.set(t, { o, h, l, c });
  }
}

async function seedEastmoney(id) {
  const secid = EM_IDS[id];
  if (!secid) return;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55&klt=1&fqt=0&end=20500101&lmt=300`;
  const res = await fetch(url);
  const j = await res.json();
  const rows = j?.data?.klines;
  if (!Array.isArray(rows)) return;
  const m = bucketOf(id);
  for (const line of rows) {
    const f = line.split(",");
    const t = Date.parse(f[0].replace(" ", "T") + "+08:00");
    const o = Number(f[1]), c = Number(f[2]), h = Number(f[3]), l = Number(f[4]);
    if ([t, o, h, l, c].every(Number.isFinite)) m.set(Math.floor(t / 60000) * 60000, { o, h, l, c });
  }
}

async function ensureSeeded(id) {
  if (seededIds.has(id)) return;
  seededIds.add(id);
  try {
    if (OKX_IDS[id]) {
      await seedGate(id);
      if (!(buckets.get(id)?.size)) await seedOkx(id);
    }
    else await seedEastmoney(id);
  } catch {
    /* 拿不到就靠实时累积 */
  }
}


// ---------- K 线持久化（本地缓存，回来还有） ----------
const STORE_KEY = "monipan:buckets:v1";
let saveTimer = null;

function loadBuckets() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!raw) return;
    for (const [id, rows] of Object.entries(raw)) {
      const m = bucketOf(id);
      for (const [t, o, h, l, c] of rows) m.set(Number(t), { o, h, l, c });
    }
  } catch {
    /* 缓存坏了就重来 */
  }
}

function saveBuckets() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const out = {};
      for (const [id, m] of buckets) {
        const rows = [...m.entries()].sort((a, b) => a[0] - b[0]).slice(-480).map(([t, b]) => [t, b.o, b.h, b.l, b.c]);
        if (rows.length) out[id] = rows;
      }
      localStorage.setItem(STORE_KEY, JSON.stringify(out));
    } catch {
      /* 配额满了就算了 */
    }
  }, 10000);
}

loadBuckets();
window.addEventListener("beforeunload", () => {
  try {
    const out = {};
    for (const [id, m] of buckets) {
      const rows = [...m.entries()].sort((a, b) => a[0] - b[0]).slice(-480).map(([t, b]) => [t, b.o, b.h, b.l, b.c]);
      if (rows.length) out[id] = rows;
    }
    localStorage.setItem(STORE_KEY, JSON.stringify(out));
  } catch {}
});

// ---------- 排行榜（HTTP 中继） ----------
// 已确认的验收/夹具 ID（仅这些，不再按昵称或余额判断）
const DENY_IDS = new Set([
  "fixture-001",   // 本轮持仓渲染验收夹具
  "sim-test-1",    // 手工注入的价格快照夹具
  "ide37l1n",      // 验收浏览器 A（玩家2644）
  "ibht627a",      // 验收浏览器 B（玩家6752）
  "4q661o44",      // 验收浏览器 A'（玩家3388）
  "idj3h943",      // 验收浏览器 B'（玩家6955）
]);

const players = new Map();
let myId = null;
let onBoard = () => {};

function toSnapshot(id, name, account) {
  const a = account || {};
  return {
    id,
    name: name || "玩家",
    cash: Number(a.cash) || 0,
    debt: Number(a.debt) || 0,
    initial: Number(a.initial) || 100000,
    positions: (a.positions || []).map((x) => ({
      i: x.instId,
      d: Math.sign(x.dir || 1),
      l: Number(x.lots) || 0,
      e: Number(x.entry) || 0,
      m: Number(x.margin) || 0,
    })),
  };
}

function computePlayer(p) {
  let unreal = 0;
  let frozen = 0;
  for (const pos of p.positions || []) {
    const inst = byId(pos.i);
    if (!inst) continue;
    frozen += Number(pos.m) || 0;
    const px = lastPrices[pos.i];
    if (Number.isFinite(px) && Number.isFinite(pos.e)) {
      unreal += (px - pos.e) * inst.multiplier * Number(pos.l) * Math.sign(pos.d || 1) * usdFactor(inst);
    }
  }
  const cash = Number(p.cash) || 0;
  const debt = Number(p.debt) || 0;
  const initial = Number(p.initial) || 100000;
  const equity = cash + frozen + unreal - debt;
  return {
    id: p.id,
    name: p.name,
    equity,
    unreal,
    debt,
    frozen,
    initial,
    pnlPct: ((equity - initial) / initial) * 100,
    positions: (p.positions || []).length,
    holds: (p.positions || []).map((x) => ({ i: x.i, d: Math.sign(x.d || 1), l: Number(x.l) || 0 })),
  };
}

function boardSnapshot() {
  const now = Date.now();
  for (const [id, p] of players) if (now - p.at > 30 * 60 * 1000) players.delete(id);
  const items = [...players.values()].filter((p) => !DENY_IDS.has(p.id))
    .map((p) => ({ ...computePlayer(p), online: now - p.at < 15000, lastSeen: p.at }))
    .sort((a, b) => b.equity - a.equity);
  items.forEach((it, i) => (it.rank = i + 1));
  return { online: items.filter((i) => i.online).length, total: items.length, players: items, updatedAt: new Date().toISOString() };
}

function publish(state) {
  if (!myId) return;
  const payload = { ...state, id: myId, at: Date.now() };
  // 自己也要出现在榜上：本地留一份，不依赖 MQTT 回环
  players.set(myId, payload);
  onBoard(boardSnapshot());
  const sig = JSON.stringify(payload.positions || []);
  const changed = sig !== lastSig;
  lastSig = sig;
  const now = Date.now();
  if (changed || now - lastPublish > 60000) {
    lastPublish = now;
    publishRaw(payload);
  }
}

export const boardLink = { connected: false, broker: "", error: "", attempts: 0 };

// ---------- HTTP 中继（ntfy.sh）：WebSocket 被运营商封锁时的替代通道 ----------
const RELAY = "https://ntfy.sh";
const ROOM_PARAM = new URLSearchParams(location.search).get("room");
const ROOM = ROOM_PARAM ? `monipan-test-${ROOM_PARAM}` : "monipan-main-v3";
const TOPIC = `${RELAY}/${ROOM}`;
let lastPublish = 0;
let lastSig = "";
let pollTimer = null;

function paintBadge() {
  const el = document.getElementById("boardLink");
  if (!el) return;
  el.textContent = boardLink.connected
    ? "榜单已连 · HTTP 中继"
    : `榜单未连${boardLink.error ? "：" + boardLink.error.slice(0, 22) : ""}`;
  el.className = boardLink.connected ? "status live" : "status stale";
}

async function publishRaw(payload) {
  try {
    const res = await fetch(TOPIC, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(payload),
    });
    boardLink.connected = res.ok;
    boardLink.broker = "ntfy.sh";
    if (!res.ok) boardLink.error = `HTTP ${res.status}`;
    paintBadge();
    return res.ok;
  } catch (e) {
    boardLink.connected = false;
    boardLink.error = String(e?.message || e);
    return false;
  }
}

let relayBackoffUntil = 0;

async function pollOnce() {
  try {
    const res = await fetch(`${TOPIC}/json?poll=1&since=15m`, { cache: "no-store" });
    if (res.status === 429) {
      relayBackoffUntil = Date.now() + 60000;
      throw new Error("HTTP 429（公共中继限流，稍后自动恢复）");
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const env = JSON.parse(line);
        const p = JSON.parse(env.message);
        if (p?.id && p.id !== myId && !DENY_IDS.has(p.id)) players.set(p.id, p);
      } catch {
        /* 跳过坏包 */
      }
    }
    boardLink.connected = true;
    boardLink.broker = "ntfy.sh";
    boardLink.error = "";
    paintBadge();
  } catch (e) {
    boardLink.connected = false;
    boardLink.error = String(e?.message || e);
    paintBadge();
  }
}

async function connectBoard(cb) {
  onBoard = cb;
  await pollOnce();
  onBoard(boardSnapshot());
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (relayBackoffUntil > Date.now()) return;
    await pollOnce();
    onBoard(boardSnapshot());
  }, 20000);
}
// 定期把离线的人刷掉
setInterval(() => onBoard(boardSnapshot()), 5000);

// ---------- 对 /api/* 的拦截实现 ----------
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

let lastAccount = null;
let lastPrices = {};

/** 用真实价格把账户快照算成排行榜需要的那几个数 */
function evaluate(account, name) {
  const a = account && Array.isArray(account.positions) ? account : { cash: 100000, initial: 100000, positions: [] };
  const t = totals(a, lastPrices);
  return {
    name: name || "玩家",
    equity: t.equity,
    unreal: t.unreal,
    pnlPct: t.pnlPct,
    positions: a.positions.length,
  };
}

export function installFetchShim() {
  const orig = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url || "";
    try {
      if (url.startsWith("/api/quotes")) {
        const warnings = [];
        const cryptoIds = SUPPORTED.filter((i) => GATE_PAIRS[i.id]).map((i) => i.id);
        const needCrypto = Date.now() - cryptoCache.at > 6000 || !cryptoCache.data.size;
        const [tx] = await Promise.all([
          txQuotes().catch((e) => {
            warnings.push(`行情取不到：${e.message}（网络拦截了 qt.gtimg.cn，或浏览器插件拦了跨域请求）`);
            return {};
          }),
          needCrypto
            ? Promise.all(
                cryptoIds.map(async (id) => {
                  const q = await gateQuote(GATE_PAIRS[id]).catch(() => null);
                  if (q) cryptoCache.data.set(id, q);
                }),
              ).then(() => {
                cryptoCache.at = Date.now();
              })
            : Promise.resolve(),
        ]);
        const btc = null;
        const items = {};
        const now = Date.now();
        for (const inst of SUPPORTED) {
          let q;
          if (OKX_IDS[inst.id]) {
            q = cryptoCache.data.get(inst.id) || null;
          } else {
            const raw = tx[inst.id] || "";
            q = raw.includes("~") ? parseUsRow(raw) : parseTxRow(inst.id, raw);
          }
          items[inst.id] = q || { ok: false, error: "取不到报价" };
          if (q) {
            pushPrice(inst.id, q.price, now);
            saveBuckets();
            lastPrices[inst.id] = q.price;
          }
        }
        return json({ updatedAt: new Date().toISOString(), items, usdCny, warnings });
      }

      if (url.startsWith("/api/candles")) {
        const u = new URL(url, location.origin);
        const id = u.searchParams.get("id") || "GC";
        await ensureSeeded(id);
        const tf = Math.max(1, Number(u.searchParams.get("tf")) || 1);
        const all = aggregate(candleRows(id), tf);
        return json({ id, tf, count: all.length, candles: all.length > 300 ? all.slice(-300) : all });
      }

      if (url.startsWith("/api/join")) {
        const body = JSON.parse(init?.body || "{}");
        let savedIdent = null;
        try { savedIdent = JSON.parse(localStorage.getItem("futures-sim-player") || "null"); } catch {}
        myId = savedIdent?.id || Math.random().toString(36).slice(2, 10);
        lastAccount = body.account;
        const nickname = savedIdent?.name || body.name;
        publish(toSnapshot(myId, nickname, body.account));
        return json({ ok: true, id: myId, board: boardSnapshot() });
      }

      if (url.startsWith("/api/sync")) {
        const body = JSON.parse(init?.body || "{}");
        if (!myId) myId = body.id || Math.random().toString(36).slice(2, 10);
        lastAccount = body.account;
        publish(toSnapshot(myId, body.name, body.account));
        return json({ ok: true, board: boardSnapshot() });
      }

      if (url.startsWith("/api/board")) return json(boardSnapshot());
    } catch (e) {
      return json({ error: String(e?.message || e) }, 500);
    }
    return orig(input, init);
  };
}

export { connectBoard, publish };
