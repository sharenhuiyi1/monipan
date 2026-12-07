// file: futures-sim/server.mjs — 零依赖行情服务（期货模拟盘专用，带 K 线聚合）
// 用: node server.mjs  →  http://127.0.0.1:8901
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INSTRUMENTS, byId } from "./public/engine.js";
import crypto from "node:crypto";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const DATA = path.join(ROOT, "data");
const STORE_FILE = path.join(DATA, "candles.json");
const PORT = Number(process.env.PORT || 8901);
const HOST = process.env.HOST || "127.0.0.1";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const CACHE_MS = 1500;
const POLL_MS = 2000;
const MAX_BUCKETS = 480; // 每个品种保留 8 小时的 1 分钟线

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

async function get(url, headers = {}, timeoutMs = 9000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function sinaQuotes(list) {
  const res = await get(`https://hq.sinajs.cn/list=${list}`, { Referer: "https://finance.sina.com.cn" });
  const text = new TextDecoder("gbk").decode(Buffer.from(await res.arrayBuffer()));
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/var hq_str_([^=]+)="([^"]*)"/);
    if (m?.[2]) out[m[1].trim()] = m[2].split(",");
  }
  return out;
}

function fut(f) {
  if (!f?.[0]) return null;
  const price = Number(f[0]);
  if (!Number.isFinite(price) || price <= 0) return null;
  const prev = Number(f[7]);
  const date = String(f[12] || "");
  const time = String(f[6] || "");
  return {
    price,
    prev: Number.isFinite(prev) && prev > 0 ? prev : null,
    changePct: Number.isFinite(prev) && prev > 0 ? ((price - prev) / prev) * 100 : null,
    high: Number(f[4]) || null,
    low: Number(f[5]) || null,
    quoteTime: date && time ? `${date} ${time}` : time || date,
  };
}

async function okxTicker(instId) {
  const res = await get(`https://www.okx.com/api/v5/market/ticker?instId=${instId}`, {}, 8000);
  const j = await res.json();
  const d = j?.data?.[0];
  if (!d) return null;
  const price = Number(d.last);
  const open = Number(d.open24h);
  if (!Number.isFinite(price)) return null;
  return {
    price,
    prev: Number.isFinite(open) ? open : null,
    changePct: Number.isFinite(open) && open ? ((price - open) / open) * 100 : null,
    high: Number(d.high24h) || null,
    low: Number(d.low24h) || null,
    quoteTime: new Date(Number(d.ts)).toISOString().slice(0, 16).replace("T", " ") + " UTC",
  };
}

/** OKX 1 分钟 K 线（比特币的历史） */
async function okxCandles(instId, limit = 300) {
  const res = await get(`https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=1m&limit=${limit}`, {}, 8000);
  const j = await res.json();
  const rows = j?.data;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => [Number(r[0]), Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4])])
    .filter((r) => r.every(Number.isFinite))
    .sort((a, b) => a[0] - b[0]);
}

/** 新浪外盘分时（当日逐分钟收盘价），用于给非加密品种补今日走势 */
async function sinaMinute(symbol) {
  try {
    const url = `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_=/GlobalFuturesService.getGlobalFuturesMinLine?symbol=${symbol}`;
    const res = await get(url, { Referer: "https://finance.sina.com.cn" }, 9000);
    const text = await res.text();
    const i = text.indexOf("=(");
    if (i < 0) return [];
    const body = text.slice(i + 2).trim().replace(/\)\s*;?\s*$/, "");
    const obj = JSON.parse(body);
    const rows = obj?.minLine_1d;
    if (!Array.isArray(rows)) return [];
    const out = [];
    for (const e of rows) {
      if (!Array.isArray(e) || e.length < 3) continue;
      const price = Number(e[1]);
      const dt = String(e.length >= 10 ? e[9] : e[5] || "");
      if (!Number.isFinite(price) || !dt) continue;
      const t = Date.parse(dt.replace(" ", "T") + "+08:00");
      if (Number.isFinite(t)) out.push([t, price]);
    }
    return out.sort((a, b) => a[0] - b[0]);
  } catch {
    return [];
  }
}

const SINA_LIST = INSTRUMENTS.filter((i) => i.sina).map((i) => i.sina).concat("fx_susdcny").join(",");

// ---------- 1 分钟 K 线存储 ----------
/** id -> Map(minuteTs -> {o,h,l,c}) */
const buckets = new Map();
const seeded = new Set();

function bucketOf(id) {
  let m = buckets.get(id);
  if (!m) {
    m = new Map();
    buckets.set(id, m);
  }
  return m;
}

function pushTick(id, price, ts = Date.now()) {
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
    if (m.size > MAX_BUCKETS) {
      const oldest = m.keys().next().value;
      m.delete(oldest);
    }
  }
}

function candleList(id) {
  const m = buckets.get(id);
  if (!m) return [];
  return [...m.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, b]) => [t, b.o, b.h, b.l, b.c]);
}

function aggregate(candles, tfMin) {
  if (tfMin <= 1) return candles;
  const step = tfMin * 60000;
  const out = [];
  let cur = null;
  for (const [t, o, h, l, c] of candles) {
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

/** 用分时数据播种：逐分钟收盘价还原成 OHLC（o = 上一分钟收盘） */
async function seedFromMinute(inst) {
  if (!inst.sina || seeded.has(inst.id)) return;
  seeded.add(inst.id);
  const pts = await sinaMinute(inst.sina.replace("hf_", ""));
  if (!pts.length) return;
  const m = bucketOf(inst.id);
  let prev = pts[0][1];
  for (const [t, price] of pts) {
    const minute = Math.floor(t / 60000) * 60000;
    if (m.has(minute)) {
      prev = price;
      continue;
    }
    m.set(minute, {
      o: prev,
      c: price,
      h: Math.max(prev, price),
      l: Math.min(prev, price),
    });
    prev = price;
  }
  while (m.size > MAX_BUCKETS) m.delete(m.keys().next().value);
}

async function seedBtc() {
  const rows = await okxCandles("BTC-USDT");
  if (!rows.length) return;
  const m = bucketOf("BTC");
  for (const [t, o, h, l, c] of rows) {
    const minute = Math.floor(t / 60000) * 60000;
    m.set(minute, { o, h, l, c });
  }
  while (m.size > MAX_BUCKETS) m.delete(m.keys().next().value);
}

function loadStore() {
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
    for (const [id, rows] of Object.entries(raw)) {
      const m = bucketOf(id);
      for (const [t, o, h, l, c] of rows) m.set(Number(t), { o, h, l, c });
    }
  } catch {
    /* 第一次跑没有存档 */
  }
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA, { recursive: true });
      const obj = {};
      for (const [id, m] of buckets) obj[id] = candleList(id);
      fs.writeFileSync(STORE_FILE, JSON.stringify(obj));
    } catch {
      /* 存不下就算了，内存里继续 */
    }
  }, 15000);
}

// ---------- 行情 ----------
let cache = { at: 0, body: null };

async function fetchQuotes() {
  const warnings = [];
  const [sinaData, btc] = await Promise.all([
    sinaQuotes(SINA_LIST).catch((e) => {
      warnings.push(`新浪行情不可用：${e.message}`);
      return {};
    }),
    okxTicker("BTC-USDT").catch((e) => {
      warnings.push(`OKX 不可用：${e.message}`);
      return null;
    }),
  ]);

  const items = {};
  const missing = [];
  for (const inst of INSTRUMENTS) {
    if (inst.id === "BTC") {
      items.BTC = btc ? { ok: true, ...btc } : { ok: false, error: "取不到报价" };
      if (!btc) missing.push(inst.short);
      continue;
    }
    const q = fut(sinaData[inst.sina]);
    items[inst.id] = q ? { ok: true, ...q } : { ok: false, error: "取不到报价" };
    if (!q) missing.push(inst.short);
  }
  if (missing.length) warnings.push(`这几种暂时没报价：${missing.join("、")}`);

  const usdCny = Number(sinaData["fx_susdcny"]?.[1]) || null;
  return { updatedAt: new Date().toISOString(), items, usdCny, warnings };
}

async function quotes() {
  if (cache.body && Date.now() - cache.at < CACHE_MS) return cache.body;
  const body = await fetchQuotes();
  cache = { at: Date.now(), body };
  return body;
}

// 后台采样：不管有没有人开页面，都持续攒 K 线
async function poll() {
  try {
    const body = await fetchQuotes();
    cache = { at: Date.now(), body };
    for (const [id, item] of Object.entries(body.items)) {
      if (item.ok) pushTick(id, item.price);
    }
    scheduleSave();
  } catch {
    /* 单次失败不影响下一轮 */
  }
}

loadStore();
loadPlayers();
seedBtc();
for (const inst of INSTRUMENTS) if (inst.sina) seedFromMinute(inst);
setInterval(poll, POLL_MS);
poll();

// ---------- 玩家 / 排行榜 ----------
/** id -> { id, name, lastSeen, joinedAt, account } */
const players = new Map();
const ONLINE_MS = 15000;
const KEEP_MS = 30 * 60 * 1000;

function cleanName(raw) {
  const n = String(raw || "").trim().replace(/[\u0000-\u001f<>]/g, "").slice(0, 12);
  return n || "无名玩家";
}

function evaluate(account, prices) {
  let unreal = 0;
  let frozen = 0;
  let count = 0;
  for (const p of account?.positions || []) {
    const inst = byId(p.instId);
    if (!inst) continue;
    count += 1;
    frozen += Number(p.margin) || 0;
    const raw = prices[p.instId];
    const px = typeof raw === "number" ? raw : raw?.price;
    if (Number.isFinite(px) && Number.isFinite(p.entry)) {
      unreal += (px - p.entry) * inst.multiplier * Number(p.lots) * Math.sign(p.dir || 1);
    }
  }
  const cash = Number(account?.cash) || 0;
  const equity = cash + frozen + unreal;
  const initial = Number(account?.initial) || 100000;
  return {
    equity,
    unreal,
    frozen,
    positions: count,
    pnlPct: ((equity - initial) / initial) * 100,
  };
}

async function board() {
  const q = await quotes().catch(() => ({ items: {} }));
  const now = Date.now();
  for (const [id, p] of players) {
    if (now - p.lastSeen > KEEP_MS) players.delete(id);
  }
  const items = [...players.values()].map((p) => {
    const ev = evaluate(p.account, q.items || {});
    return {
      id: p.id,
      name: p.name,
      online: now - p.lastSeen < ONLINE_MS,
      equity: ev.equity,
      unreal: ev.unreal,
      pnlPct: ev.pnlPct,
      positions: ev.positions,
      joinedAt: p.joinedAt,
      lastSeen: p.lastSeen,
    };
  });
  items.sort((a, b) => b.equity - a.equity);
  items.forEach((it, i) => (it.rank = i + 1));
  return {
    online: items.filter((i) => i.online).length,
    total: items.length,
    players: items,
    updatedAt: new Date().toISOString(),
  };
}

const PLAYERS_FILE = path.join(DATA, "players.json");
let playersSaveTimer = null;

function loadPlayers() {
  try {
    const raw = JSON.parse(fs.readFileSync(PLAYERS_FILE, "utf8"));
    for (const p of raw || []) {
      if (p && p.id) players.set(p.id, { ...p, lastSeen: 0 }); // 重启后先当作离开
    }
  } catch {
    /* 第一次跑没有存档 */
  }
}

function schedulePlayersSave() {
  if (playersSaveTimer) return;
  playersSaveTimer = setTimeout(() => {
    playersSaveTimer = null;
    try {
      fs.mkdirSync(DATA, { recursive: true });
      fs.writeFileSync(PLAYERS_FILE, JSON.stringify([...players.values()]));
    } catch {
      /* ignore */
    }
  }, 10000);
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (e) {
        reject(new Error("bad json"));
      }
    });
    req.on("error", reject);
  });
}

// ---------- HTTP ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const json = (code, obj) => {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(obj));
  };

  if (url.pathname === "/api/quotes") {
    try {
      json(200, await quotes());
    } catch (e) {
      json(502, { error: String(e?.message || e) });
    }
    return;
  }

  if (url.pathname === "/api/join" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const id = crypto.randomUUID().slice(0, 8);
      players.set(id, {
        id,
        name: cleanName(body.name),
        lastSeen: Date.now(),
        joinedAt: Date.now(),
        account: body.account || null,
      });
      schedulePlayersSave();
      json(200, { ok: true, id, board: await board() });
    } catch (e) {
      json(400, { ok: false, error: String(e?.message || e) });
    }
    return;
  }

  if (url.pathname === "/api/sync" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const p = players.get(String(body.id || ""));
      if (!p) {
        json(404, { ok: false, error: "玩家不存在，重新进一次" });
        return;
      }
      p.lastSeen = Date.now();
      if (body.name) p.name = cleanName(body.name);
      if (body.account) p.account = body.account;
      schedulePlayersSave();
      json(200, { ok: true, board: await board() });
    } catch (e) {
      json(400, { ok: false, error: String(e?.message || e) });
    }
    return;
  }

  if (url.pathname === "/api/board") {
    json(200, await board());
    return;
  }

  if (url.pathname === "/health") {
    json(200, { ok: true, instruments: INSTRUMENTS.length, players: players.size, uptime: process.uptime() });
    return;
  }

  if (url.pathname === "/api/candles") {
    const id = url.searchParams.get("id") || "GC";
    const tf = Math.max(1, Math.min(60, Number(url.searchParams.get("tf")) || 1));
    const all = aggregate(candleList(id), tf);
    const candles = all.length > 300 ? all.slice(-300) : all;
    json(200, { id, tf, count: candles.length, candles });
    return;
  }

  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(buf);
  });
});

function lanUrls() {
  const out = [];
  try {
    const nets = os.networkInterfaces();
    for (const list of Object.values(nets)) {
      for (const n of list || []) {
        if (n.family === "IPv4" && !n.internal) out.push(`http://${n.address}:${PORT}`);
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

server.listen(PORT, HOST, () => {
  console.log(`期货模拟盘已启动（${INSTRUMENTS.length} 个品种）`);
  console.log(`  本机     http://127.0.0.1:${PORT}`);
  if (HOST === "0.0.0.0") {
    for (const u of lanUrls()) console.log(`  局域网   ${u}   ← 同一个 WiFi 的朋友用这个`);
    console.log("  注意：这会把页面暴露给同一网络里的人，用完 Ctrl+C 关掉");
  } else {
    console.log("  想给同一 WiFi 的朋友玩：HOST=0.0.0.0 node server.mjs（或双击 分享给朋友.command）");
  }
});
