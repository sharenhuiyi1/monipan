// file: futures-sim/public/chart.js — 极简 K 线渲染器（canvas，无依赖）
// 蜡烛用国内习惯：涨红跌绿。

const UP = "#ff5a55";
const DOWN = "#25c187";
const GRID = "rgba(255,255,255,0.06)";
const TEXT = "#7d8b9f";

export function drawChart(canvas, opts) {
  const { candles = [], decimals = 2, price = null, positions = [], hover = null, tf = 1 } = opts || {};
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 900;
  const cssH = canvas.clientHeight || 320;

  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const padR = 58;
  const padL = 6;
  const padT = 10;
  const padB = 20;
  const plotW = cssW - padL - padR;
  const plotH = cssH - padT - padB;

  if (!candles.length) {
    ctx.fillStyle = TEXT;
    ctx.font = "12px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("这个品种还没攒到 K 线，等几分钟或者换一个品种", cssW / 2, cssH / 2);
    return;
  }

  // 价格区间：蜡烛 + 现价 + 持仓线都纳入视野
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of candles) {
    lo = Math.min(lo, c[3]);
    hi = Math.max(hi, c[2]);
  }
  const extras = [
    ...positions.map((p) => p.entry),
    ...positions.map((p) => p.liq),
    ...positions.map((p) => p.tp),
    ...positions.map((p) => p.sl),
    price,
  ].filter((v) => Number.isFinite(v));
  for (const v of extras) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
  if (hi === lo) {
    hi += Math.abs(hi) * 0.001 + 1e-6;
    lo -= Math.abs(lo) * 0.001 + 1e-6;
  }
  const span = hi - lo;
  lo -= span * 0.06;
  hi += span * 0.06;

  const x = (i) => padL + ((i + 0.5) / candles.length) * plotW;
  const y = (v) => padT + (1 - (v - lo) / (hi - lo)) * plotH;

  // 网格 + 右侧价格
  ctx.font = "12.5px -apple-system, PingFang SC, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const rows = 4;
  for (let i = 0; i <= rows; i++) {
    const v = lo + ((hi - lo) * i) / rows;
    const yy = y(v);
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(padL + plotW, yy);
    ctx.stroke();
    ctx.fillStyle = TEXT;
    ctx.fillText(v.toFixed(decimals), padL + plotW + 6, yy);
  }

  // 蜡烛
  const slot = plotW / candles.length;
  const bodyW = Math.max(3, Math.min(16, slot * 0.72));
  for (let i = 0; i < candles.length; i++) {
    const [, o, h, l, c] = candles[i];
    const up = c >= o;
    const color = up ? UP : DOWN;
    const cx = x(i);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, y(h));
    ctx.lineTo(cx, y(l));
    ctx.stroke();
    const yo = y(o);
    const yc = y(c);
    const top = Math.min(yo, yc);
    const bh = Math.max(2, Math.abs(yc - yo));
    ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    if (Math.abs(yc - yo) < 1.2) {
      ctx.fillRect(cx - bodyW / 2, top - 1, bodyW, 2);
    }
    if (i === candles.length - 1) {
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 1;
      ctx.strokeRect(cx - bodyW / 2 - 1.5, top - 1.5, bodyW + 3, Math.max(2, bh) + 3);
    }
  }

  // 波动提示：整段几乎没动
  let flatCount = 0;
  for (const c of candles) if (Math.abs(c[2] - c[3]) < 0.0001) flatCount++;
  if (flatCount / candles.length > 0.6) {
    ctx.fillStyle = "rgba(255,179,107,0.9)";
    ctx.font = "12px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("这段行情几乎没有波动（休市或冷门时段），价格线是平的", cssW / 2, padT + 14);
  }

  // 时间刻度
  ctx.fillStyle = TEXT;
  ctx.textAlign = "center";
  const marks = Math.min(5, candles.length);
  for (let i = 0; i < marks; i++) {
    const idx = Math.round((i * (candles.length - 1)) / Math.max(1, marks - 1));
    const t = new Date(candles[idx][0]);
    const label = t.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
    ctx.fillText(label, x(idx), cssH - 8);
  }

  // 持仓线：开仓（金）与强平（红）
  const line = (value, color, label, dash) => {
    if (!Number.isFinite(value)) return;
    const yy = y(value);
    if (yy < padT - 2 || yy > padT + plotH + 2) return;
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(padL + plotW, yy);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = color;
    ctx.textAlign = "right";
    ctx.font = "10.5px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(label, padL + plotW - 2, yy - 7);
  };
  for (const p of positions) {
    line(p.entry, "#d8a531", `${p.dir > 0 ? "多" : "空"} ${p.lots} 手开仓`, [4, 4]);
    if (Number.isFinite(p.tp)) line(p.tp, "#4aa8ff", "止盈", [5, 3]);
    if (Number.isFinite(p.sl)) line(p.sl, "#ff9f43", "止损", [5, 3]);
    line(p.liq, "rgba(255,90,85,0.85)", "强平", [2, 4]);
  }

  // 现价线 + 标签
  if (Number.isFinite(price)) {
    const yy = y(price);
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = "rgba(232,239,248,0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(padL + plotW, yy);
    ctx.stroke();
    ctx.restore();

    const tag = price.toFixed(decimals);
    ctx.font = "700 12.5px -apple-system, PingFang SC, sans-serif";
    const w = ctx.measureText(tag).width + 12;
    ctx.fillStyle = "rgba(232,239,248,0.95)";
    const tw = Math.min(w, padR - 6);
    ctx.fillRect(padL + plotW + 2, yy - 9, tw, 18);
    ctx.fillStyle = "#0a0e14";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, padL + plotW + 2 + tw / 2, yy);
  }

  // 十字光标
  if (hover && hover.index >= 0 && hover.index < candles.length) {
    const cx = x(hover.index);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, padT + plotH);
    ctx.stroke();

    const c = candles[hover.index];
    const t = new Date(c[0]);
    const label = `${t.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })}  开 ${c[1].toFixed(decimals)}  高 ${c[2].toFixed(decimals)}  低 ${c[3].toFixed(decimals)}  收 ${c[4].toFixed(decimals)}  (${tf} 分钟)`;
    ctx.font = "11px -apple-system, PingFang SC, sans-serif";
    const w = ctx.measureText(label).width + 14;
    const bx = Math.min(Math.max(4, cx - w / 2), cssW - w - 4);
    ctx.fillStyle = "rgba(10,14,20,0.92)";
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.beginPath();
    ctx.roundRect(bx, padT + 2, w, 20, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#c8d4e3";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, bx + 7, padT + 12);
  }
}

/** 把 canvas 上的鼠标位置换算成蜡烛下标 */
export function indexFromEvent(canvas, ev, count) {
  const rect = canvas.getBoundingClientRect();
  const padL = 6;
  const padR = 58;
  const plotW = rect.width - padL - padR;
  const rel = (ev.clientX - rect.left - padL) / plotW;
  if (rel < 0 || rel > 1) return -1;
  return Math.min(count - 1, Math.max(0, Math.floor(rel * count)));
}
