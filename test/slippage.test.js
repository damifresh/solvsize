// test/slippage.test.js — pure-math tests, no Coingecko calls.
// Run with: npm test  (uses node --test)
import test from "node:test";
import assert from "node:assert/strict";
import { slippage, firstOrderSlip, fillCost, sweep, statsMedian, statsQuantile, sma } from "../src/slippage.js";

const cfg = { sweepUsd: [1000, 5000, 10000, 25000, 50000, 100000] };

// --- spot-move model: (1 + S/R)^2 - 1  with R = single-side USD reserves ----

test("slippage: zero trade → zero move", () => {
  assert.equal(slippage(100000, 0), 0);
  assert.equal(slippage(0, 10000), 0);
  assert.equal(slippage(100000, -1), 0);
});

test("slippage: small order ≈ 2·firstOrder (asymptotic)", () => {
  // R_total = $2M → y0 = $1M.
  // S = $1,000 → S/y0 = 0.001 → exact = 2·0.001 + 0.001² = 0.002001
  // firstOrder = 2·(S / R_total) = 0.001  (R_total is in the denominator)
  // So exact ≈ 2× firstOrder as S/y0 → 0.
  const R = 2_000_000; // y0 = 1_000_000
  assert.ok(Math.abs(slippage(R, 1000) - 0.002001) < 1e-9);
  assert.ok(Math.abs(firstOrderSlip(R, 1000) - 0.001) < 1e-12);
  assert.ok(slippage(R, 1000) > firstOrderSlip(R, 1000));
});

test("slippage: large order → quadratic dominates", () => {
  const R = 200_000; // y0 = 100_000
  // S = 100_000 → S/y0 = 1 → exact = (1+1)^2 - 1 = 3 = 300%
  assert.ok(Math.abs(slippage(R, 100000) - 3.0) < 1e-12);
  // firstOrder = 2·(S/2M... wait R_total = 200_000) = 2·(100000/200000) = 1
  // firstOrder does NOT match because the first-order model breaks at 50%+ of the pool.
  assert.ok(Math.abs(firstOrderSlip(R, 100000) - 1.0) < 1e-12);
  assert.ok(slippage(R, 100000) > 2.5 * firstOrderSlip(R, 100000));
});

test("slippage: monotone in size", () => {
  for (const S of [500, 1000, 2000, 10000, 50000, 100000]) {
    for (const S2 of [500, 1000, 2000, 10000, 50000, 100000]) {
      if (S < S2) assert.ok(slippage(200000, S) <= slippage(200000, S2));
    }
  }
});

test("slippage: monotone decreasing in reserves", () => {
  for (const R of [10_000, 100_000, 1_000_000, 10_000_000]) {
    for (const R2 of [10_000, 100_000, 1_000_000, 10_000_000]) {
      if (R < R2) assert.ok(slippage(R, 10000) >= slippage(R2, 10000));
    }
  }
});

test("fillCost: cost ≈ S × (1 + ΔP/2)", () => {
  const R = 100_000, S = 1000;
  const move = slippage(R, S);
  assert.ok(Math.abs(fillCost(R, S) - S * (1 + move / 2)) < 1e-9);
  assert.ok(fillCost(R, S) > S); // never cheaper than the notional
});

test("sweep: one row per size, correct shape", () => {
  const rows = sweep(200000, cfg.sweepUsd);
  assert.equal(rows.length, cfg.sweepUsd.length);
  for (const r of rows) {
    assert.ok(r.size > 0);
    assert.ok(!isNaN(r.spotMovePct));
    assert.ok(!isNaN(r.firstOrderPct));
    assert.ok(r.spotMovePct >= r.firstOrderPct);
    assert.ok(r.fillCostUsd >= r.size);
  }
});

test("sweep: worst row is the largest size", () => {
  const rows = sweep(200000, cfg.sweepUsd);
  const max = rows.reduce((a, b) => b.spotMovePct > a.spotMovePct ? b : a, rows[0]);
  assert.equal(max.size, Math.max(...cfg.sweepUsd));
});

// --- stats -------------------------------------------------------------------

test("statsMedian: odd and even lengths", () => {
  assert.equal(statsMedian([3, 1, 2]), 2);
  assert.equal(statsMedian([4, 1, 3, 2]), 2.5);
  assert.equal(statsMedian([]), 0);
  assert.equal(statsMedian([7]), 7);
});

test("statsQuantile: endpoints and middle", () => {
  const a = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(statsQuantile(a, 0), 1);
  assert.equal(statsQuantile(a, 1), 10);
  // floor(0.5 * 10) = 5 → a[5] = 6 (0-indexed), which is the 6th element. Correct for
  // "the value at p95 of the histogram" interpretation.
  assert.equal(statsQuantile(a, 0.5), 6);
});

// --- utils -------------------------------------------------------------------

test("sma: nulls before window, then rolling mean", () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(sma([1, 2, 3, 4], 4), [null, null, null, 2.5]);
});