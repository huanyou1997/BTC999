/* =====================================================================
   api.js — 编排层
   主数据 ← Bitget (REST 播种, 实时由 ws.js 推送);
   恐惧贪婪 ← alternative.me (降级缓存);
   多时间级别背离 ← 各级别小K线集 + divergenceOf。
   主数据失败抛错, 其余全部静默降级。
   ===================================================================== */
import { fetchBitgetSeed, fetchBitgetCandles, SYMBOL } from "./bitget.js";
import { fetchFearGreed } from "./sentiment.js";
import { divergenceOf, trendOf } from "./indicators.js";

const TFS = ["15m", "30m", "1h", "4h", "1D", "1W"];

/* --- 最近有效值缓存: 单轮抓取失败不再让因子组"掉线" --- */
const TTL = { fg: 12 * 3600 * 1000, tfx: 10 * 60 * 1000 };
const _c = { fg: { v: null, t: 0 }, tfx: { v: null, t: 0, key: "" } };
const cGet = (k, key) => { const c = _c[k]; return c.v != null && Date.now() - c.t < TTL[k] && (key === undefined || c.key === key) ? c.v : null; };
const cSet = (k, v, key) => { _c[k] = { v, t: Date.now(), key }; };

async function fetchTFExtras(currentTf, seedCandles) {
  const others = TFS.filter((t) => t !== currentTf);
  const results = await Promise.allSettled(others.map((t) => fetchBitgetCandles(t, 80)));
  const divMap = {}, trendMap = {};
  divMap[currentTf] = divergenceOf(seedCandles);
  trendMap[currentTf] = trendOf(seedCandles);
  others.forEach((t, i) => {
    const ck = results[i].status === "fulfilled" ? results[i].value : null;
    divMap[t] = ck ? divergenceOf(ck) : null;   // null=抓取失败(可用缓存补), "无"=真无背离
    trendMap[t] = ck ? trendOf(ck) : null;
  });
  return { divMap, trendMap };
}

export async function fetchAll(tf) {
  const [seedR, fgR] = await Promise.allSettled([fetchBitgetSeed(tf), fetchFearGreed()]);
  if (seedR.status !== "fulfilled") throw seedR.reason || new Error("行情获取失败");
  const seed = seedR.value;
  let fearGreed = fgR.status === "fulfilled" ? fgR.value : null;
  if (fearGreed) cSet("fg", fearGreed); else fearGreed = cGet("fg");
  let divMap = null, trendMap = null;
  try {
    const ex = await fetchTFExtras(tf, seed.candles);
    const cached = cGet("tfx", tf);
    divMap = { ...ex.divMap }; trendMap = { ...ex.trendMap };
    if (cached) for (const k of TFS) {                       // 逐级别: 本轮失败(null)用最近有效值补
      if (divMap[k] == null && cached.divMap && cached.divMap[k] != null) divMap[k] = cached.divMap[k];
      if (trendMap[k] == null && cached.trendMap && cached.trendMap[k] != null) trendMap[k] = cached.trendMap[k];
    }
    cSet("tfx", { divMap, trendMap }, tf);
  } catch {
    const cached = cGet("tfx", tf);
    if (cached) { divMap = cached.divMap; trendMap = cached.trendMap; }
  }
  const ticker = { ...seed.ticker };
  const funding = ticker.funding; delete ticker.funding;
  return {
    ticker, candles: seed.candles, book: seed.book,
    derivs: { funding, taker: seed.taker },
    sentiment: { fearGreed },
    divMap, trendMap,
  };
}

export { SYMBOL };
