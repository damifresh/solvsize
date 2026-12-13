// coingecko.js — fetch + cache. Singleton key from .env.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const here  = (p) => join(__dir, p);
const DATA  = here("../data");
if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });

function loadKey() {
  const envFile = here("../.env");
  let key = process.env.COINGECKO_API_KEY;
  if (!key && existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = line.match(/^COINGECKO_API_KEY=(.+)$/);
      if (m) { key = m[1].trim(); break; }
    }
  }
  if (!key) throw new Error("COINGECKO_API_KEY not set. cp .env.example .env and fill yours in.");
  return key;
}

function get(url, key) {
  return fetch(`https://pro-api.coingecko.com/api/v3${url}`, {
    headers: { "x-cg-pro-api-key": key },
    signal: AbortSignal.timeout(20000),
  }).then(async (r) => {
    if (!r.ok) throw new Error(`Coingecko ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  });
}

/**
 * tokenPools(tokenAddr) → attributes from GET /onchain/networks/solana/tokens/{addr}/pools
 */
export async function tokenPools(tokenAddr) {
  const key = loadKey();
  const r = await get(`/onchain/networks/solana/tokens/${tokenAddr}/pools?per_page=10`, key);
  return (r.data || []).map(p => p.attributes || p);
}

/**
 * topPool(tokenAddr) → the largest-reserve pool, with name+address+usd fields.
 */
export async function topPool(tokenAddr) {
  const pools = await tokenPools(tokenAddr);
  if (!pools.length) throw new Error(`No pools found for token ${tokenAddr}`);
  const sorted = [...pools].sort((a, b) =>
    parseFloat(b.reserve_in_usd || 0) - parseFloat(a.reserve_in_usd || 0));
  return sorted[0];
}

/**
 * poolOhlcv(poolAddr, timeframe = "day") → [ts, o, h, l, c, usdVol], most-recent first.
 */
export async function poolOhlcv(poolAddr, timeframe = "day") {
  const key = loadKey();
  const r = await get(`/onchain/networks/solana/pools/${poolAddr}/ohlcv/${timeframe}`, key);
  const list = r?.data?.attributes?.ohlcv_list || [];
  // Cache for repeatability + offline re-runs
  const cachePath = here(`../data/ohlcv_${poolAddr.slice(0, 8)}_${timeframe}.json`);
  writeFileSync(cachePath, JSON.stringify({ list, fetchedAt: new Date().toISOString() }, null, 2));
  return list;
}

/**
 * Read a cached OHLCV file (offline / test mode).
 */
export function loadCachedOhlcv(cacheId, timeframe = "day") {
  const p = here(`../data/ohlcv_${cacheId}_${timeframe}.json`);
  if (!existsSync(p)) throw new Error(`No cache at ${p}. Run a live analysis first.`);
  return JSON.parse(readFileSync(p, "utf8")).list;
}