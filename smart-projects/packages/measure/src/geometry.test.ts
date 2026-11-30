import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carpetEstimate, GeometryError, interiorAngles, measureShape, rectangle, Vertex } from './geometry';

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} ≈ ${b}`);

test('rectangle: area, perimeter, bounding box', () => {
  const s = measureShape(rectangle(4000, 3000));
  assert.equal(s.area, 12_000_000);
  assert.equal(s.perimeter, 14_000);
  assert.deepEqual(s.bbox, { minX: 0, minY: 0, maxX: 4000, maxY: 3000 });
});

test('area does not depend on orientation, position or rotation', () => {
  const pts = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 4000 }, { x: 0, y: 4000 }];
  const base = measureShape(pts).area;
  assert.equal(base, 14_000_000, 'L-shape: 5000×2000 + 2000×2000');
  near(measureShape([...pts].reverse()).area, base);
  near(measureShape(pts.map((p) => ({ x: p.x + 12345, y: p.y - 999 }))).area, base);
  const a = 0.6;
  near(measureShape(pts.map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) }))).area, base);
});

test('arcs: a circle from two semicircles', () => {
  const r = 2000;
  const s = measureShape([{ x: r, y: 0, bulge: 1 }, { x: -r, y: 0, bulge: 1 }]);
  near(s.area, Math.PI * r * r);
  near(s.perimeter, 2 * Math.PI * r);
  near(s.bbox.maxY, r, 1e-3); near(s.bbox.minY, -r, 1e-3);
});

test('arcs: a rectangular room with a semicircular bay window', () => {
  const pts: Vertex[] = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000, bulge: 1 }, { x: 0, y: 3000 }];
  const s = measureShape(pts);
  near(s.area, 12_000_000 + Math.PI * 2000 ** 2 / 2);
  near(s.perimeter, 10_000 + Math.PI * 2000);
  near(s.bbox.maxY, 5000, 1e-3);
  // The same bay bulging inwards removes the area instead.
  near(measureShape(pts.map((p) => (p.bulge ? { ...p, bulge: -1 } : p))).area, 12_000_000 - Math.PI * 2000 ** 2 / 2);
  // Reversing the outline (clockwise) with the bulge flipped describes the same room.
  const cw: Vertex[] = [{ x: 0, y: 0 }, { x: 0, y: 3000, bulge: -1 }, { x: 4000, y: 3000 }, { x: 4000, y: 0 }];
  near(measureShape(cw).area, s.area);
});

test('a shallow arc (quarter-circle segment) matches the segment formula', () => {
  // Chord 2000 with a 90° arc: r = 1000√2, segment = r²/2 (π/2 − 1)
  const b = Math.tan(Math.PI / 8);
  const s = measureShape([{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000, bulge: b }, { x: 0, y: 2000 }]);
  const r = 1000 * Math.SQRT2;
  near(s.area, 4_000_000 + (r * r / 2) * (Math.PI / 2 - 1));
});

test('invalid outlines are rejected', () => {
  const code = (pts: Vertex[]) => { try { measureShape(pts); return 'ok'; } catch (e) { return (e as GeometryError).code; } };
  assert.equal(code([{ x: 0, y: 0 }, { x: 1, y: 1 }]), 'too_few_points');
  assert.equal(code([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }]), 'zero_area');
  assert.equal(code([{ x: 0, y: 0 }, { x: 1000, y: 1000 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }]), 'self_intersecting');
  assert.equal(code([{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 5 }]), 'invalid_point');
});

test('interior angles reveal right angles and the reflex corner of an L-shaped room', () => {
  assert.deepEqual(interiorAngles(rectangle(4000, 3000)), [90, 90, 90, 90]);
  const l = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 4000 }, { x: 0, y: 4000 }];
  assert.deepEqual(interiorAngles(l), [90, 90, 90, 270, 90, 90]);
  assert.deepEqual(interiorAngles([...l].reverse()), [90, 90, 270, 90, 90, 90]);
  const sum = interiorAngles(l).reduce((a, b) => a + b, 0);
  assert.equal(sum, (6 - 2) * 180);
});

test('wall-to-wall carpet picks the direction needing less roll', () => {
  const c = carpetEstimate(rectangle(5000, 3500), 4000, 100);
  // along x: 1 strip × 5100 = 5100; along y: 2 strips × 3600 = 7200
  assert.equal(c.direction, 'x');
  assert.equal(c.strips, 1);
  assert.equal(c.totalLengthMm, 5100);
  assert.equal(c.wastePct, 14.2, '(20.4 − 17.5) / 20.4 m²');
  const big = carpetEstimate(rectangle(9000, 7000), 4000, 100);
  assert.deepEqual([big.direction, big.strips, big.totalLengthMm], ['x', 2, 18200]);
  assert.ok(big.purchasedAreaMm2 >= big.areaMm2);
});
