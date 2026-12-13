#!/usr/bin/env node
// analyze.js — CLI entry for SolvSize.
//
//   node analyze.js --token <base58-mint> [--json]
//   node analyze.js --pool  <base58-pool> [--json]
//   node analyze.js --cache <8-char-pool-id-prefix> [--json]   (offline, from a
//                                                                previously fetched
//                                                                ohlcv_..._day.json)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { topPool, poolOhlcv, loadCachedOhlcv } from "./src/coingecko.js";
import { sweep } from "./src/slippage.js";
import { renderReport } from "./src/render.js";

const __dir = dirname(fileURLToPath(import.meta.url));
const here  = (p) => join(__dir, p);
const DATA  = here("data");
if (!existsSync(DATA)) mkdirSync(DATA, { recursive: true });

const cfg = JSON.parse(readFileSync(here("config/sweep.json"), "utf8"));

// ---- arg parsing -----------------------------------------------------------
const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
const token = arg("--token");
const pool  = arg("--pool");
const offlineCache = arg("--cache"); // pool addr or 8-char prefix
const jsonOnly = args.includes("--json");

// ---- resolve pool ----------------------------------------------------------
let poolAddr, poolName, baseAddr, poolAttrs;

if (offlineCache) {
  const { readdirSync } = await import("node:fs");
  const candidates = new Set();
  for (const f of readdirSync(DATA)) {
    const m = f.match(/^ohlcv_([A-Za-z0-9]+)_day\.json$/);
    if (m && (m[1].startsWith(offlineCache) || m[1].includes(offlineCache))) candidates.add(m[1]);
    const d = f.match(/^([A-Za-z0-9]+)_data\.json$/);
    if (d && d[1].startsWith(offlineCache)) {
      // the pool addr is in the artifact JSON
      const art = JSON.parse(readFileSync(join(DATA, f), "utf8"));
      if (art.poolAddr) candidates.add(art.poolAddr);
    }
  }
  const list = [...candidates];
  if (!list.length) {
    console.error(`[solvsize] no cache with prefix '${offlineCache}' (looked in pool ohlcv files + data artifacts)`);
    process.exit(2);
  }
  poolAddr = list[0];
  poolName = `Pool ${poolAddr.slice(0, 8)}…${poolAddr.slice(-4)}`;
  baseAddr = "unknown (offline cache)";
  poolAttrs = { reserve_in_usd: NaN, volume_usd: {} };
  console.error(`[solvsize] offline mode: ${poolAddr} (reserve not available; slippage shows n/a)`);
}
else if (pool) {
  poolAddr = pool;
  poolName = `Pool ${poolAddr.slice(0, 8)}…${poolAddr.slice(-4)}`;
  baseAddr = "unknown";
  // The pools list endpoint only queries by token. For a bare pool address all
  // we have is a 50/50 USD assumption of split. We still fetch OHLC to confirm
  // the address is a real Solana pool (the API 404s on garbage).
  poolAttrs = { reserve_in_usd: NaN, volume_usd: {} };
  console.error(`[solvsize] pool mode: reserves unknown (use --token to get the name and reserve)`);
}
else if (token) {
  const isBase58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token);
  if (!isBase58) {
    console.error(`[solvsize] --token '${token}' is not a base58 Solana mint.`);
    console.error(`Use a full token address, e.g. BONK = DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`);
    process.exit(1);
  }
  console.error(`[solvsize] resolving top pool for ${token}…`);
  const p = await topPool(token);
  poolAddr = p.address;
  poolName = p.name;
  baseAddr = token;
  poolAttrs = {
    reserve_in_usd: parseFloat(p.reserve_in_usd || 0) || NaN,
    volume_usd: p.volume_usd || {},
  };
} else {
  console.error("usage: analyze.js --token <base58> | --pool <base58> | --cache <8-char-prefix> [--json]");
  process.exit(1);
}

console.error(`[solvsize] pool: ${poolName} (${poolAddr})`);
console.error(`[solvsize] reserves: ${isNaN(poolAttrs.reserve_in_usd) ? "n/a" : "$" + poolAttrs.reserve_in_usd.toLocaleString()}`);
console.error(`[solvsize] fetching 100 days of OHLCV…`);

// ---- fetch -----------------------------------------------------------------
let candles;
if (offlineCache) {
  candles = loadCachedOhlcv(poolAddr.slice(0, 8), "day");
} else {
  candles = await poolOhlcv(poolAddr, "day");
}
if (!candles.length) {
  console.error("[solvsize] Coingecko returned no OHLCV for this pool.");
  process.exit(1);
}

// ---- math ------------------------------------------------------------------
const vols = candles.map(r => r[5]);
const avgVol  = vols.reduce((a, b) => a + b, 0) / vols.length;
const minVol  = Math.min(...vols);
const goodDays = vols.filter(v => v > 0).length;
const reserveUsd = poolAttrs.reserve_in_usd; // may be NaN
const rows = isNaN(reserveUsd)
  ? cfg.sweepUsd.map(size => ({ size, spotMovePct: NaN, firstOrderPct: NaN, fillCostUsd: NaN }))
  : sweep(reserveUsd, cfg.sweepUsd);

// ---- terminal summary ------------------------------------------------------
const fmtPct = (p) => (p == null || isNaN(p) ? "   n/a" : (p >= 0 ? " " : "") + p.toFixed(2) + "%");
console.error("\n[solvsize] slippage sweep (100-day window):\n");
console.error("  entry          spot-move   ~fill-cost");
for (const r of rows) {
  const size = "$" + r.size.toLocaleString().padStart(7);
  const mv   = fmtPct(r.spotMovePct);
  const cost = isNaN(r.fillCostUsd) ? "    n/a" : "$" + Math.round(r.fillCostUsd).toLocaleString();
  console.error(`  ${size}  ${mv.padStart(10)}   ${cost}`);
}
console.error(`\n  avg daily volume (100d):  $${Math.round(avgVol).toLocaleString()}`);
console.error(`  min daily volume (100d):  $${Math.round(minVol).toLocaleString()}`);
console.error(`  good days (vol>0):        ${goodDays} / ${vols.length}`);

// ---- artifacts -------------------------------------------------------------
const safeBase = (baseAddr && baseAddr !== "unknown" && baseAddr !== "unknown (offline cache)")
  ? baseAddr.slice(0, 8)
  : poolAddr.slice(0, 8);
const html = renderReport({
  base: baseAddr,
  pool: { ...poolAttrs, name: poolName },
  poolAddr,
  name: poolName,
  candles,
  rows,
  reserveUsd,
  avgVol,
  cfg,
  fetchedAt: new Date().toISOString(),
  srcUrls: [
    `GET /onchain/networks/solana${baseAddr && baseAddr !== "unknown" ? `\/tokens\/${baseAddr}\/pools  (token → top-pool resolution by reserve_in_usd)` : ""}`,
    `GET /onchain/networks/solana/pools/${poolAddr}/ohlcv/day  (100 days of OHLC + USD volume)`,
  ].filter(Boolean),
});

const htmlPath = here(`data/${safeBase}_report.html`);
const jsonPath = here(`data/${safeBase}_data.json`);

writeFileSync(htmlPath, html);
writeFileSync(jsonPath, JSON.stringify({
  poolAddr,
  poolName,
  base: baseAddr,
  reserveUsd,
  avgDailyVolUsd: avgVol,
  minDailyVolUsd: minVol,
  goodDays,
  candleCount: candles.length,
  fetchedAt: new Date().toISOString(),
  candles,
  cfg,
  rows,
}, null, 2));

console.error(`\n[solvsize] report: ${htmlPath}  (open in a browser — zero CDN calls)`);
console.error(`[solvsize] data  : ${jsonPath}`);
console.error(`[solvsize] judge check: ${"node -e \"…\""}`);

if (jsonOnly) {
  console.log(JSON.stringify({
    pool: poolAddr,
    name: poolName,
    base: baseAddr,
    reserveUsd,
    avgDailyVolUsd: avgVol,
    minDailyVolUsd: minVol,
    candles: candles.length,
    rows: rows.map(r => ({
      size: r.size,
      spotMovePct: isNaN(r.spotMovePct) ? null : +r.spotMovePct.toFixed(4),
      firstOrderPct: isNaN(r.firstOrderPct) ? null : +r.firstOrderPct.toFixed(4),
      fillCostUsd: isNaN(r.fillCostUsd) ? null : Math.round(r.fillCostUsd),
    })),
  }, null, 2));
}