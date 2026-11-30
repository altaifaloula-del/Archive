import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlindResult, calculate, CurtainResult, DEFAULT_SETTINGS, OpeningInput } from './curtain';

const curtain = (i: Partial<OpeningInput>, o = {}) => {
  const r = calculate({ product: 'curtain', widthMm: 2000, heightMm: 1500, mount: 'wall', lengthType: 'floor', trackHeightMm: 2700, ...i }, o);
  assert.ok(r.ok, JSON.stringify(r.issues));
  return r.result as CurtainResult;
};
const codes = (i: Partial<OpeningInput>) => {
  const r = calculate({ product: 'curtain', widthMm: 2000, heightMm: 1500, mount: 'wall', ...i });
  return r.issues.map((x) => `${x.severity}:${x.code}`);
};

test('A — wall-mounted pair to the floor (worked example)', () => {
  const r = curtain({});
  // track 2000 + 2×150; drop 2700 − 10
  assert.equal(r.trackWidthMm, 2300);
  assert.equal(r.finishedDropMm, 2690);
  // pleated 2300×2 = 4600; per panel ⌈(4600+100)/2⌉ + 2×50 = 2450; 2 panels
  assert.equal(r.pleatedWidthMm, 4600);
  assert.equal(r.panelFlatWidthMm, 2450);
  assert.equal(r.flatWidthMm, 4900);
  // usable 2800 − 30 = 2770 → 1 width per panel
  assert.equal(r.widthsPerPanel, 1);
  assert.equal(r.totalWidths, 2);
  // cut 2690 + 150 + 200
  assert.equal(r.cutLengthMm, 3040);
  assert.equal(r.fabricPerOpeningMm, 6080);
  // 6080 × 1.05 = 6384 → next 10 cm
  assert.equal(r.fabricOrderMm, 6400);
  // purchased 6080×2800 = 17,024,000; used 4900×3040 = 14,896,000 → 12.5 %
  assert.equal(r.wasteAreaMm2, 2_128_000);
  assert.equal(r.wastePct, 12.5);
  assert.equal(r.hooksPerOpening, 26, '2 × (⌈2400/2/100⌉ + 1)');
  assert.equal(r.liningPerOpeningMm, 0);
  assert.equal(r.trackOrderMm, 2300);
});

test('B — recessed single panel to the sill, patterned fabric, blackout lining (worked example)', () => {
  const r = curtain({ mount: 'recess', lengthType: 'sill', widthMm: 1200, heightMm: 1400, trackHeightMm: null, panels: 1,
    fullness: 2.5, fabricWidthMm: 1400, patternRepeatMm: 640, lining: 'blackout' });
  assert.equal(r.trackWidthMm, 1190);
  assert.equal(r.finishedDropMm, 1390);
  assert.equal(r.pleatedWidthMm, 2975, '⌈1190 × 2.5⌉');
  assert.equal(r.panelFlatWidthMm, 3075, 'no centre overlap for one panel');
  assert.equal(r.widthsPerPanel, 3, '⌈3075 / 1370⌉');
  assert.equal(r.cutLengthMm, 1920, '1740 rounded up to 3 × 640');
  assert.equal(r.fabricPerOpeningMm, 6400, '3 × 1920 + one repeat to match');
  assert.equal(r.liningPerOpeningMm, 3280, '2 widths of 2800 lining × (1390 + 150 + 100)');
  assert.equal(r.fabricOrderMm, 6800, '6720 → 6800');
  assert.equal(r.liningOrderMm, 3500, '3444 → 3500');
  assert.equal(r.wastePct, 40.3);
  assert.equal(r.hooksPerOpening, 13);
});

test('C — wide sheer railroaded (turned) when the drop fits the fabric width', () => {
  const r = curtain({ widthMm: 4000, trackHeightMm: 2600, fabricWidthMm: 3000, fullness: 2.5, method: 'railroad' });
  assert.equal(r.trackWidthMm, 4300);
  assert.equal(r.finishedDropMm, 2590);
  assert.equal(r.panelFlatWidthMm, 5525, '⌈(10750 + 100)/2⌉ + 100');
  assert.equal(r.fabricPerOpeningMm, 11050, 'fabric length = flat width, no seams');
  assert.equal(r.totalWidths, null);
  assert.equal(r.fabricOrderMm, 11700, '11602.5 → 11700');
  const tooTall = calculate({ product: 'curtain', widthMm: 4000, heightMm: 1500, mount: 'wall', lengthType: 'floor', trackHeightMm: 2700, fabricWidthMm: 3000, method: 'railroad' });
  assert.equal(tooTall.ok, false);
  assert.deepEqual(tooTall.issues.map((i) => i.code), ['railroad_too_tall']);
});

test('D — drop rules for each mount and length', () => {
  assert.equal(curtain({ mount: 'wall', lengthType: 'sill', trackHeightMm: null }).finishedDropMm, 1650, '1500 + 150');
  assert.equal(curtain({ mount: 'wall', lengthType: 'below_sill', trackHeightMm: null }).finishedDropMm, 1800, '1500 + 150 + 150');
  assert.equal(curtain({ mount: 'ceiling', lengthType: 'sill', trackHeightMm: 2800, sillHeightMm: 900 }).finishedDropMm, 1890);
  assert.equal(curtain({ mount: 'ceiling', lengthType: 'below_sill', trackHeightMm: 2800, sillHeightMm: 900 }).finishedDropMm, 2050);
  assert.equal(curtain({ mount: 'recess', lengthType: 'floor', trackHeightMm: 2100 }).finishedDropMm, 2090, 'recessed door to floor');
  assert.equal(curtain({ mount: 'ceiling', lengthType: 'floor', trackHeightMm: 2800 }).trackWidthMm, 2300);
});

test('missing or contradictory measurements are errors, not guesses', () => {
  assert.deepEqual(codes({ lengthType: 'floor' }), ['error:track_height_required']);
  assert.deepEqual(codes({ mount: 'ceiling', lengthType: 'sill', trackHeightMm: 2800 }), ['error:sill_height_required']);
  assert.deepEqual(codes({ mount: 'ceiling', lengthType: 'sill' }), ['error:track_height_required']);
  assert.deepEqual(codes({ mount: 'ceiling', lengthType: 'sill', trackHeightMm: 900, sillHeightMm: 1000 }), ['error:sill_above_track']);
  assert.deepEqual(codes({ mount: 'recess', lengthType: 'below_sill' }), ['error:below_sill_in_recess']);
  assert.deepEqual(codes({ widthMm: 50, lengthType: 'sill' }), ['error:invalid_width']);
  assert.deepEqual(codes({ widthMm: 1200.5, lengthType: 'sill' }), ['error:invalid_width'], 'whole millimetres only');
  assert.deepEqual(codes({ heightMm: 0, lengthType: 'sill' }), ['error:invalid_height']);
  assert.deepEqual(codes({ quantity: 0, lengthType: 'sill' }), ['error:invalid_quantity']);
  assert.deepEqual(codes({ fullness: 4, lengthType: 'sill' }), ['error:invalid_fullness']);
  assert.deepEqual(codes({ fabricWidthMm: 500, lengthType: 'sill' }), ['error:invalid_fabric_width']);
  assert.deepEqual(codes({ patternRepeatMm: -1, lengthType: 'sill' }), ['error:invalid_repeat']);
  assert.deepEqual(codes({ mount: 'recess', lengthType: 'sill', widthMm: 100, heightMm: 100 }).length, 0);
});

test('warnings flag unusual but possible values', () => {
  assert.deepEqual(codes({ lengthType: 'sill', fullness: 1.2 }), ['warning:low_fullness']);
  assert.deepEqual(codes({ lengthType: 'sill', fullness: 3.2 }), ['warning:high_fullness']);
  assert.deepEqual(codes({ trackHeightMm: 1200 }), ['warning:track_too_low']);
});

test('quantity multiplies totals; the order adds waste once on the total', () => {
  const r = curtain({ quantity: 3 });
  assert.equal(r.fabricTotalMm, 18240);
  assert.equal(r.fabricOrderMm, 19200, '18240 × 1.05 = 19152 → 19200');
  const noWaste = curtain({ quantity: 3 }, { wastePct: 0 });
  assert.equal(noWaste.fabricOrderMm, 18300);
});

test('settings can be overridden per tenant or opening', () => {
  const r = curtain({}, { sideExtensionMm: 200, headerMm: 100, hemMm: 100 });
  assert.equal(r.trackWidthMm, 2400);
  assert.equal(r.cutLengthMm, 2890);
  assert.equal(DEFAULT_SETTINGS.sideExtensionMm, 150, 'defaults are immutable');
});

test('roller blinds: recess and wall rules, roll allowance, width limit', () => {
  const rec = calculate({ product: 'roller_blind', widthMm: 1000, heightMm: 1500, mount: 'recess', quantity: 3 });
  assert.ok(rec.ok);
  const b = rec.result as BlindResult;
  assert.deepEqual([b.blindWidthMm, b.blindDropMm, b.areaMm2, b.fabricPerOpeningMm, b.fabricTotalMm, b.fabricOrderMm],
    [990, 1500, 1_485_000, 1800, 5400, 5700]);
  const wall = calculate({ product: 'roller_blind', widthMm: 1000, heightMm: 1500, mount: 'wall' });
  assert.ok(wall.ok);
  assert.deepEqual([(wall.result as BlindResult).blindWidthMm, (wall.result as BlindResult).blindDropMm], [1100, 1650]);
  const wide = calculate({ product: 'roller_blind', widthMm: 2600, heightMm: 1500, mount: 'wall' });
  assert.equal(wide.ok, false);
  assert.equal(wide.issues[0].code, 'blind_too_wide');
});

// ---- property tests (deterministic pseudo-random) ----
function rng(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];
const int = (r: () => number, a: number, b: number) => a + Math.floor(r() * (b - a + 1));

test('properties hold for 5,000 random curtains', () => {
  const r = rng(20261130);
  let checked = 0;
  for (let k = 0; k < 5000; k++) {
    const input: OpeningInput = {
      product: 'curtain', widthMm: int(r, 300, 8000), heightMm: int(r, 300, 3500), mount: pick(r, ['wall', 'ceiling', 'recess'] as const),
      lengthType: pick(r, ['floor', 'sill', 'below_sill'] as const), trackHeightMm: int(r, 2000, 5000), sillHeightMm: int(r, 300, 1200),
      fullness: pick(r, [1.5, 1.8, 2, 2.2, 2.5, 3]), panels: pick(r, [1, 2] as const), fabricWidthMm: pick(r, [1400, 1500, 2800, 3000]),
      patternRepeatMm: pick(r, [0, 0, 320, 640, 910]), quantity: int(r, 1, 6), lining: pick(r, ['none', 'blackout'] as const),
    };
    const out = calculate(input);
    if (!out.ok) continue;
    const c = out.result as CurtainResult;
    const usable = input.fabricWidthMm! - 2 * DEFAULT_SETTINGS.seamMm;
    checked++;
    assert.ok(c.widthsPerPanel! * usable >= c.panelFlatWidthMm, 'enough widths for the panel');
    assert.ok((c.widthsPerPanel! - 1) * usable < c.panelFlatWidthMm, 'not one width too many');
    assert.ok(c.flatWidthMm >= c.trackWidthMm * c.fullness, 'flat width covers fullness');
    assert.ok(c.cutLengthMm >= c.finishedDropMm + DEFAULT_SETTINGS.headerMm + DEFAULT_SETTINGS.hemMm, 'cut covers drop and allowances');
    if (input.patternRepeatMm) assert.equal(c.cutLengthMm % input.patternRepeatMm, 0, 'cut on the repeat');
    assert.ok(c.fabricOrderMm >= c.fabricTotalMm, 'order ≥ need');
    assert.equal(c.fabricOrderMm % 100, 0, 'order in 10 cm steps');
    assert.ok(c.fabricOrderMm - c.fabricTotalMm * 1.05 < 100, 'order not inflated beyond one step');
    assert.ok(c.wastePct >= 0 && c.wastePct < 100);
    for (const v of Object.values(c)) if (typeof v === 'number') assert.ok(Number.isFinite(v));
    // A wider opening never needs less fabric.
    const wider = calculate({ ...input, widthMm: input.widthMm + 100 });
    if (wider.ok) assert.ok((wider.result as CurtainResult).fabricTotalMm >= c.fabricTotalMm, 'monotonic in width');
  }
  assert.ok(checked > 2500, `enough valid samples (${checked})`);
});
