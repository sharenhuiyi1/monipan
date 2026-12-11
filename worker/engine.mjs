// file: futures-sim/public/engine.js — 期货模拟盘核心（纯函数，浏览器与 node 共用）
// 规则对齐真实保证金期货：手数 × 合约乘数 = 名义价值，按品种保证金率冻结资金，逐笔盯市，反向波动到强平价自动爆仓。
//
// 报价单位约定：multiplier 已把「报价格式」折算进去了。
// 例：玉米报价是「美分/蒲式耳」，1 手 5000 蒲式耳 → multiplier = 5000/100 = 50，
//     名义价值 = 报价 × 50；跳 0.25（美分）= 0.25 × 50 = 12.5 美元。

export const CONFIG = {
  maintainRatio: 0.65, // 维持保证金 = 开仓保证金的 65%，跌到这个数就强平
  openFeePerLot: 2.4, // 兜底值，实际按品种 fee 表
  closeFeePerLot: 2.4,
  initialCash: 100000,
};

export const GROUPS = ["贵金属", "能源", "工业金属", "股指", "农产品", "波动率", "加密", "美股"];

const _ALL_INSTRUMENTS = [
  {
    id: "GC", sina: "hf_GC", group: "贵金属", name: "纽约黄金", short: "黄金",
    unit: "盎司", multiplier: 100, tick: 0.1, decimals: 2, marginRate: 0.06,
    plain: "一手 = 100 盎司，涨 1 美元一手赚 100 美元。",
    why: "打仗、通胀、降息预期都往这里躲，是宏观情绪的体温计。",
    spread: 1, fee: { perLot: 2.4, closeTodayMult: 2 },
  },
  {
    id: "SI", sina: "hf_SI", group: "贵金属", name: "纽约白银", short: "白银",
    unit: "盎司", multiplier: 5000, tick: 0.005, decimals: 3, marginRate: 0.08,
    plain: "一手 = 5000 盎司，同样行情，波动比黄金大一半。",
    why: "一半贵金属一半工业金属，光伏需求一动它就跟着动。",
    spread: 1, fee: { perLot: 2.4, closeTodayMult: 2 },
  },
  {
    id: "CL", sina: "hf_CL", group: "能源", name: "WTI 原油", short: "原油",
    unit: "桶", multiplier: 1000, tick: 0.01, decimals: 2, marginRate: 0.08,
    plain: "一手 = 1000 桶，涨 1 美元一手赚 1000 美元。",
    why: "通胀的源头。它一涨，机票、快递、菜价全跟着动。",
    spread: 1, fee: { perLot: 2.5, closeTodayMult: 2 },
  },
  {
    id: "NG", sina: "hf_NG", group: "能源", name: "美国天然气", short: "天然气",
    unit: "百万英热", multiplier: 10000, tick: 0.001, decimals: 3, marginRate: 0.10,
    plain: "一手 = 10000 单位，价格便宜但一跳就是 10 美元。",
    why: "冬天取暖、夏天发电，季节性最强的品种之一。",
    spread: 1, fee: { perLot: 2.5, closeTodayMult: 2 },
  },
  {
    id: "HG", sina: "hf_HG", group: "工业金属", name: "美铜", short: "铜",
    unit: "磅", multiplier: 250, tick: 0.05, decimals: 3, marginRate: 0.08,
    plain: "报价是「美分/磅」，一手 = 25000 磅，一跳 12.5 美元。",
    why: "经济的体温计。工厂开工、电网投资都吃铜。",
    spread: 1, fee: { perLot: 2.5, closeTodayMult: 2 },
  },
  {
    id: "ES", sina: "hf_ES", group: "股指", name: "标普500期货", short: "标普500",
    unit: "点", multiplier: 50, tick: 0.25, decimals: 2, marginRate: 0.05,
    plain: "一手 = 指数点数 × 50 美元，跳 0.25 点 = 12.5 美元。",
    why: "美国 500 家大公司的合体，全球风险偏好的基准。",
    spread: 1, fee: { perLot: 2.1, closeTodayMult: 3 },
  },
  {
    id: "NQ", sina: "hf_NQ", group: "股指", name: "纳指100期货", short: "纳指100",
    unit: "点", multiplier: 20, tick: 0.25, decimals: 2, marginRate: 0.06,
    plain: "一手 = 指数点数 × 20 美元，跳 0.25 点 = 5 美元。",
    why: "科技股集中营，涨得凶跌得也凶，波动是标普的 1.5 倍。",
    spread: 1, fee: { perLot: 2.1, closeTodayMult: 3 },
  },
  {
    id: "C", sina: "hf_C", group: "农产品", name: "美国玉米", short: "玉米",
    unit: "蒲式耳", multiplier: 50, tick: 0.25, decimals: 3, marginRate: 0.06,
    plain: "报价「美分/蒲式耳」，一手 = 5000 蒲式耳，一跳 0.25 美分 = 12.5 美元。",
    why: "喂猪、做乙醇、做糖浆，天气和种植面积报告直接砸盘。",
    spread: 1, fee: { perLot: 1.8, closeTodayMult: 2 },
  },
  {
    id: "S", sina: "hf_S", group: "农产品", name: "美国大豆", short: "大豆",
    unit: "蒲式耳", multiplier: 50, tick: 0.25, decimals: 3, marginRate: 0.06,
    plain: "一手 = 5000 蒲式耳，一跳 12.5 美元。",
    why: "中美贸易和南美天气的双重博弈，新闻驱动最明显。",
    spread: 1, fee: { perLot: 1.8, closeTodayMult: 2 },
  },
  {
    id: "W", sina: "hf_W", group: "农产品", name: "美国小麦", short: "小麦",
    unit: "蒲式耳", multiplier: 50, tick: 0.25, decimals: 3, marginRate: 0.06,
    plain: "一手 = 5000 蒲式耳，一跳 12.5 美元。",
    why: "黑海局势、出口禁令一类的消息，能一夜之间把价格拉起来。",
    spread: 1, fee: { perLot: 1.8, closeTodayMult: 2 },
  },
  {
    id: "KC", sina: "hf_KC", group: "农产品", name: "咖啡", short: "咖啡",
    unit: "磅", multiplier: 375, tick: 0.05, decimals: 3, marginRate: 0.10,
    plain: "报价「美分/磅」，一手 = 37500 磅，一跳 0.05 美分 = 18.75 美元。",
    why: "巴西一场霜冻就能翻倍，是最好理解「供给冲击」的品种。",
    spread: 1, fee: { perLot: 2.2, closeTodayMult: 2 },
  },
  {
    id: "CC", sina: "hf_CC", group: "农产品", name: "可可", short: "可可",
    unit: "吨", multiplier: 10, tick: 1, decimals: 2, marginRate: 0.10,
    plain: "一手 = 10 吨，跳 1 美元 = 10 美元。",
    why: "西非减产时能涨到怀疑人生，教科书级的逼空行情。",
    spread: 1, fee: { perLot: 2.2, closeTodayMult: 2 },
  },
  {
    id: "CT", sina: "hf_CT", group: "农产品", name: "棉花", short: "棉花",
    unit: "磅", multiplier: 500, tick: 0.01, decimals: 3, marginRate: 0.08,
    plain: "报价「美分/磅」，一手 = 50000 磅，一跳 5 美元。",
    why: "服装成本的上游，跟天气和种植意向报告走。",
    spread: 1, fee: { perLot: 2.0, closeTodayMult: 2 },
  },
  {
    id: "LE", sina: "hf_LE", group: "农产品", name: "活牛", short: "活牛",
    unit: "磅", multiplier: 400, tick: 0.025, decimals: 3, marginRate: 0.08,
    plain: "报价「美分/磅」，一手 = 40000 磅，一跳 10 美元。",
    why: "牛群周期特别长，涨起来能连涨两年，和股票完全不同节奏。",
    spread: 1, fee: { perLot: 2.1, closeTodayMult: 2 },
  },
  {
    id: "VX", sina: "hf_VX", group: "波动率", name: "VIX 恐慌指数", short: "VIX",
    unit: "点", multiplier: 1000, tick: 0.05, decimals: 3, marginRate: 0.20,
    plain: "一手 = 点数 × 1000 美元，跳 0.05 点 = 50 美元，保证金要两成。",
    why: "市场害怕程度的报价。股市跌它涨，是唯一「越乱越贵」的品种。",
    spread: 1, fee: { perLot: 2.4, closeTodayMult: 2 },
  },
  {
    id: "BTC", sina: null, group: "加密", name: "比特币（永续）", short: "比特币",
    unit: "枚", multiplier: 1, tick: 1, decimals: 1, marginRate: 0.10,
    plain: "一手 = 1 枚，24 小时不停，波动最凶。",
    why: "没有收盘价，没有涨跌停，仓位管理不到位一晚上就能归零。",
    spread: 2, fee: { pct: 0.0003, closeTodayMult: 1 },
  },
];

const CLOUD_IDS = new Set(["GC", "SI", "CL", "NG", "HG", "ES", "C", "S", "W", "BTC"]);

// 云端版新增品种（腾讯/OKX 有 CORS，能直接从前端取）
const CLOUD_EXTRA = [
  { id: "OIL", group: "能源", name: "布伦特原油", short: "布伦特", unit: "桶", multiplier: 1000, tick: 0.01, decimals: 2, marginRate: 0.08, spread: 1, fee: { perLot: 2.5, closeTodayMult: 2 },
    plain: "一手 = 1000 桶，欧洲原油基准，通常比 WTI 贵几美元。", why: "全球大部分原油按它定价，中东局势一动它就跳。" },
  { id: "NDX", group: "股指", name: "纳斯达克100指数", short: "纳指指数", unit: "点", multiplier: 20, tick: 0.25, decimals: 2, marginRate: 0.06, spread: 1, fee: { perLot: 2.1, closeTodayMult: 3 },
    plain: "一手 = 指数点数 × 20 美元，跳 0.25 点 = 5 美元。", why: "科技股集体情绪，比标普更极端。" },
  { id: "DJI", group: "股指", name: "道琼斯指数", short: "道琼斯", unit: "点", multiplier: 5, tick: 1, decimals: 2, marginRate: 0.05, spread: 1, fee: { perLot: 2.1, closeTodayMult: 3 },
    plain: "一手 = 点数 × 5 美元，跳 1 点 = 5 美元。", why: "30 家老牌巨头加权，价格加权制，和纳指不同步。" },
  { id: "HSI", group: "股指", name: "恒生指数", short: "恒生", unit: "点", multiplier: 5, tick: 1, decimals: 2, marginRate: 0.08, spread: 1, fee: { perLot: 2.2, closeTodayMult: 3 },
    plain: "一手 = 点数 × 5 美元，跳 1 点 = 5 美元。", why: "港股情绪，A 股和美股之间那块缓冲区。" },
  { id: "HSCEI", group: "股指", name: "国企指数", short: "国企指数", unit: "点", multiplier: 5, tick: 1, decimals: 2, marginRate: 0.08, spread: 1, fee: { perLot: 2.2, closeTodayMult: 3 },
    plain: "一手 = 点数 × 5 美元，跳 1 点 = 5 美元。", why: "在港上市的中资大盘股，比恒指更贴近国内基本面。" },
  { id: "HSTECH", group: "股指", name: "恒生科技指数", short: "恒科", unit: "点", multiplier: 5, tick: 0.2, decimals: 2, marginRate: 0.10, spread: 1, fee: { perLot: 2.2, closeTodayMult: 3 },
    plain: "一手 = 点数 × 5 美元，跳 0.2 点 = 1 美元。", why: "互联网龙头打包，波动比恒指凶一倍。" },
  { id: "VIX", group: "波动率", name: "VIX 恐慌指数", short: "VIX", unit: "点", multiplier: 1000, tick: 0.05, decimals: 2, marginRate: 0.20, spread: 1, fee: { perLot: 2.4, closeTodayMult: 2 },
    plain: "一手 = 点数 × 1000 美元，跳 0.05 点 = 50 美元。这里报的是指数现货，不是期货合约。", why: "市场害怕程度的报价，股市跌它涨。" },
  { id: "ETH", group: "加密", name: "以太坊", short: "以太坊", unit: "枚", multiplier: 1, tick: 0.1, decimals: 2, marginRate: 0.10, spread: 2, fee: { pct: 0.0003, closeTodayMult: 1 },
    plain: "一手 = 1 枚，24 小时交易。", why: "跟着比特币走，但波动更凶，以太坊还有个 gas 费的独立叙事。" },
  { id: "SOL", group: "加密", name: "Solana", short: "SOL", unit: "枚", multiplier: 1, tick: 0.01, decimals: 2, marginRate: 0.10, spread: 2, fee: { pct: 0.0003, closeTodayMult: 1 },
    plain: "一手 = 1 枚，24 小时交易。", why: "高吞吐公链代币，涨的时候比大饼猛，跌的时候更狠。" },
  { id: "AAPL", group: "美股", name: "苹果", short: "苹果", unit: "股", multiplier: 100, tick: 0.01, decimals: 2, marginRate: 0.20, spread: 1, fee: { pct: 0.0002, closeTodayMult: 1 },
    plain: "一手 = 100 股，按合约价值 20% 收保证金。", why: "全球最大消费电子公司，财报夜波动巨大。" },
  { id: "NVDA", group: "美股", name: "英伟达", short: "英伟达", unit: "股", multiplier: 100, tick: 0.01, decimals: 2, marginRate: 0.20, spread: 1, fee: { pct: 0.0002, closeTodayMult: 1 },
    plain: "一手 = 100 股，保证 20%。", why: "AI 行情的总龙头，一天动 5% 是常态。" },
  { id: "TSLA", group: "美股", name: "特斯拉", short: "特斯拉", unit: "股", multiplier: 100, tick: 0.01, decimals: 2, marginRate: 0.20, spread: 1, fee: { pct: 0.0002, closeTodayMult: 1 },
    plain: "一手 = 100 股，保证 20%。", why: "散户最爱的波动制造机，消息驱动极强。" },
  { id: "AMZN", group: "美股", name: "亚马逊", short: "亚马逊", unit: "股", multiplier: 100, tick: 0.01, decimals: 2, marginRate: 0.20, spread: 1, fee: { pct: 0.0002, closeTodayMult: 1 },
    plain: "一手 = 100 股，保证 20%。", why: "电商 + 云服务，消费和科技两头都沾。" },
  { id: "META", group: "美股", name: "Meta", short: "Meta", unit: "股", multiplier: 100, tick: 0.01, decimals: 2, marginRate: 0.20, spread: 1, fee: { pct: 0.0002, closeTodayMult: 1 },
    plain: "一手 = 100 股，保证 20%。", why: "广告收入是宏观温度计，砍资本开支时波动剧烈。" },
];

export const INSTRUMENTS = [..._ALL_INSTRUMENTS.filter((i) => CLOUD_IDS.has(i.id)), ...CLOUD_EXTRA];

export const byId = (id) => INSTRUMENTS.find((x) => x.id === id);

export function notional(inst, lots, price) {
  return inst.multiplier * lots * price;
}

export function marginRateOf(inst) {
  return Number.isFinite(inst.marginRate) ? inst.marginRate : 0.08;
}

export function openMargin(inst, lots, price) {
  return notional(inst, lots, price) * marginRateOf(inst);
}

/** 该品种允许的最高杠杆 = 1 / 默认保证金率（黄金 6% → 16 倍） */
export function maxLeverage(inst) {
  return Math.max(1, Math.floor(1 / marginRateOf(inst) + 1e-9));
}

/** 选了杠杆之后的实际保证金率 */
export function rateForLeverage(inst, leverage) {
  // 不指定就用品种自身的保证金率（黄金 6% = 16.7 倍）
  if (!Number.isFinite(Number(leverage)) || Number(leverage) <= 0) {
    const rate = marginRateOf(inst);
    return { lev: 1 / rate, rate };
  }
  const lev = Math.min(maxLeverage(inst), Math.max(1, Number(leverage)));
  return { lev, rate: 1 / lev };
}

/** 点差（跳数） */
export function spreadOf(inst) {
  return Number.isFinite(inst.spread) ? inst.spread : 1;
}

/**
 * 市价单实际成交价：买入吃卖一（加半个点差），卖出吃买一（减半个点差）。
 * side: 1 = 买（开多 / 平空）, -1 = 卖（开空 / 平多）
 * slippageTicks 是额外滑点，行情急的时候才会大于 0。
 */
export function fillPrice(inst, mid, side, slippageTicks = 0) {
  const half = (spreadOf(inst) * inst.tick) / 2;
  const slip = (Number(slippageTicks) || 0) * inst.tick;
  const delta = half + slip;
  const raw = side > 0 ? mid + delta : mid - delta;
  return Number(raw.toFixed(Math.max(inst.decimals, 2)));
}

/** 点差吃掉的成本（美元） */
export function spreadCost(inst, lots, slippageTicks = 0) {
  return (spreadOf(inst) / 2 + (Number(slippageTicks) || 0)) * inst.tick * inst.multiplier * lots;
}

/** 手续费：按手固定，或按名义价值百分比；平今仓加收 */
export function commissionOf(inst, lots, price, { isClose = false, isToday = false } = {}) {
  const fee = inst.fee || { perLot: CONFIG.openFeePerLot, closeTodayMult: 1 };
  let base;
  if (Number.isFinite(fee.pct)) base = inst.multiplier * lots * price * fee.pct;
  else base = (fee.perLot ?? CONFIG.openFeePerLot) * lots;
  const mult = isClose && isToday ? (fee.closeTodayMult ?? 1) : 1;
  return base * mult;
}

/** 开平一个来回的全部成本（点差 + 双边手续费），用来算「赚多少才够本」 */
export function roundTripCost(inst, lots, price, { isToday = false } = {}) {
  const open = commissionOf(inst, lots, price);
  const close = commissionOf(inst, lots, price, { isClose: true, isToday });
  return open + close + spreadCost(inst, lots);
}

export function tickValue(inst, lots, leverageIn) {
  return inst.tick * inst.multiplier * lots;
}

/** 维持保证金 = 开仓保证金 × maintainRatio（浮亏吃掉剩下的部分就强平）。 */
export function maintainMarginOf(pos, cfg = CONFIG) {
  return pos.margin * cfg.maintainRatio;
}

/** 强平价：保证金跌到维持线时对应的价格。 */
export function liquidationPrice(pos, cfg = CONFIG) {
  const inst = byId(pos.instId);
  const buffer = pos.margin - maintainMarginOf(pos, cfg);
  const move = buffer / (inst.multiplier * pos.lots);
  return pos.dir > 0 ? pos.entry - move : pos.entry + move;
}

export function unrealized(pos, price) {
  const inst = byId(pos.instId);
  return (price - pos.entry) * inst.multiplier * pos.lots * pos.dir;
}

export function createAccount(cfg = CONFIG) {
  return {
    cash: cfg.initialCash,
    initial: cfg.initialCash,
    fees: 0,
    seq: 1,
    positions: [],
    closed: [],
    equityHistory: [],
  };
}

export function frozenMargin(acct) {
  return acct.positions.reduce((s, p) => s + p.margin, 0);
}

export function totals(acct, prices) {
  let unreal = 0;
  for (const p of acct.positions) {
    const px = prices?.[p.instId];
    if (Number.isFinite(px)) unreal += unrealized(p, px);
  }
  const frozen = frozenMargin(acct);
  const equity = acct.cash + frozen + unreal;
  return {
    cash: acct.cash,
    frozen,
    unreal,
    equity,
    available: acct.cash,
    fees: acct.fees || 0,
    pnlPct: ((equity - acct.initial) / acct.initial) * 100,
    riskRatio: equity > 0 ? (frozen / equity) * 100 : 999,
  };
}

/** 开仓。返回 { ok, error?, position? } */
export function openPosition(acct, instId, dir, lots, price, opts = {}) {
  const cfg = opts.cfg || CONFIG;
  const inst = byId(instId);
  if (!inst) return { ok: false, error: "没有这个品种" };
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "价格还没取到" };
  const n = Math.floor(Number(lots));
  if (!Number.isFinite(n) || n < 1) return { ok: false, error: "手数至少 1 手" };

  const { lev, rate } = rateForLeverage(inst, opts.leverage);
  const margin = notional(inst, n, price) * rate;
  const fee = commissionOf(inst, n, price);
  if (acct.cash < margin + fee) {
    return {
      ok: false,
      error: `可用资金不够：${inst.short} ${n} 手 ${lev} 倍杠杆要 $${(margin + fee).toFixed(2)}，现在只有 $${acct.cash.toFixed(2)}`,
    };
  }

  acct.cash -= margin + fee;
  acct.fees = (acct.fees || 0) + fee;
  const pos = {
    id: `P${acct.seq++}`,
    instId,
    dir: dir > 0 ? 1 : -1,
    lots: n,
    entry: price,
    margin,
    leverage: lev,
    openFee: fee,
    tp: Number.isFinite(opts.tp) && opts.tp > 0 ? opts.tp : null,
    sl: Number.isFinite(opts.sl) && opts.sl > 0 ? opts.sl : null,
    openedAt: Date.now(),
  };
  acct.positions.push(pos);
  return { ok: true, position: pos };
}

/** 平仓。 */
export function closePosition(acct, posId, price, cfg = CONFIG, reason = "手动平仓") {
  const i = acct.positions.findIndex((p) => p.id === posId);
  if (i < 0) return { ok: false, error: "没有这个持仓" };
  const pos = acct.positions[i];
  const inst = byId(pos.instId);
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "价格还没取到" };

  const pnl = unrealized(pos, price);
  const sameDay = new Date(pos.openedAt).toDateString() === new Date().toDateString();
  const fee = commissionOf(inst, pos.lots, price, { isClose: true, isToday: sameDay });
  acct.cash += pos.margin + pnl - fee;
  acct.fees = (acct.fees || 0) + fee;
  acct.positions.splice(i, 1);
  const trade = {
    ...pos,
    exit: price,
    pnl,
    closeFee: fee,
    closeToday: sameDay,
    netPnl: pnl - pos.openFee - fee,
    closedAt: Date.now(),
    reason,
    instName: inst.name,
  };
  acct.closed.unshift(trade);
  if (acct.closed.length > 200) acct.closed.length = 200;
  return { ok: true, trade };
}

/** 盯市：更新浮动盈亏，触发强平。返回被强平的单子。 */
export function markToMarket(acct, prices, cfg = CONFIG) {
  const events = [];
  for (const pos of [...acct.positions]) {
    const px = prices?.[pos.instId];
    if (!Number.isFinite(px)) continue;

    // 1) 止损（先保命）
    if (Number.isFinite(pos.sl)) {
      const hitSl = pos.dir > 0 ? px <= pos.sl : px >= pos.sl;
      if (hitSl) {
        const inst = byId(pos.instId);
        const fill = fillPrice(inst, pos.sl, pos.dir > 0 ? -1 : 1);
        const r = closePosition(acct, pos.id, fill, cfg, "止损触发");
        if (r.ok) events.push({ kind: "sl", trade: r.trade });
        continue;
      }
    }

    // 2) 止盈
    if (Number.isFinite(pos.tp)) {
      const hitTp = pos.dir > 0 ? px >= pos.tp : px <= pos.tp;
      if (hitTp) {
        const r = closePosition(acct, pos.id, pos.tp, cfg, "止盈触发");
        if (r.ok) events.push({ kind: "tp", trade: r.trade });
        continue;
      }
    }

    // 3) 强平
    const liq = liquidationPrice(pos, cfg);
    const hit = pos.dir > 0 ? px <= liq : px >= liq;
    if (hit) {
      const r = closePosition(acct, pos.id, liq, cfg, "触及强平价，爆仓");
      if (r.ok) events.push({ kind: "liq", trade: r.trade });
    }
  }
  const t = totals(acct, prices);
  acct.equityHistory.push({ t: Date.now(), v: t.equity });
  if (acct.equityHistory.length > 600) acct.equityHistory.splice(0, acct.equityHistory.length - 600);
  return events;
}

export function resetAccount(cfg = CONFIG) {
  return createAccount(cfg);
}

