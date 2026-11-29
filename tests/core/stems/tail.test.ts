import { describe, expect, it } from 'vitest';
import { decodeTail, encodeTail } from '../../../src/core/stems/tail.ts';
import type { SavedTail } from '../../../src/core/stems/tail.ts';

function tailOf(n: number, start: number, segment: number, stems = 4): SavedTail {
  const f = (k: number) => Float32Array.from({ length: n }, (_, i) => Math.fround((i + 1) * 0.001 * (k + 1) - 0.3));
  return { segment, tail: { start, weights: f(99), sums: Array.from({ length: stems }, (_, t) => [f(t * 2), f(t * 2 + 1)]) } };
}

/** A version 1 file (M3a): 20-byte header, always 4 stems. */
function encodeV1(saved: SavedTail): Uint8Array {
  const n = saved.tail.weights.length;
  const buf = new ArrayBuffer(20 + 4 * n * 9);
  const v = new DataView(buf);
  'MTST'.split('').forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
  v.setUint32(4, 1, true);
  v.setUint32(8, saved.segment, true);
  v.setUint32(12, saved.tail.start, true);
  v.setUint32(16, n, true);
  let o = 20;
  for (const a of [saved.tail.weights, ...saved.tail.sums.flat()]) for (let i = 0; i < n; i++, o += 4) v.setFloat32(o, a[i]!, true);
  return new Uint8Array(buf);
}

describe('tail file', () => {
  it.each([0, 1, 17, 85995])('round-trips a 4-stem tail of %i samples', (n) => {
    const saved = tailOf(n, 257985, 3);
    const bytes = encodeTail(saved);
    expect(bytes.byteLength).toBe(24 + 4 * n * 9);
    expect(decodeTail(bytes)).toEqual(saved);
  });

  it.each([1, 4, 6])('round-trips a tail of %i stems', (stems) => {
    const saved = tailOf(33, 1234, 2, stems);
    const bytes = encodeTail(saved);
    expect(bytes.byteLength).toBe(24 + 4 * 33 * (1 + 2 * stems));
    const back = decodeTail(bytes);
    expect(back).toEqual(saved);
    expect(back!.tail.sums).toHaveLength(stems);
  });

  it('writes the documented version 2 header, little-endian', () => {
    const bytes = encodeTail(tailOf(2, 0x01020304, 7, 6));
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('MTST');
    expect([...bytes.slice(4, 24)]).toEqual([2, 0, 0, 0, 6, 0, 0, 0, 7, 0, 0, 0, 4, 3, 2, 1, 2, 0, 0, 0]);
    const v = new DataView(bytes.buffer);
    expect(v.getFloat32(24, true)).toBe(Math.fround(0.001 * 100 - 0.3)); // first weight
    expect(v.getFloat32(32, true)).toBe(Math.fround(0.001 - 0.3)); // first stem left, first sample
  });

  it('reads a version 1 file as 4 stems', () => {
    const saved = tailOf(9, 500, 4);
    expect(decodeTail(encodeV1(saved))).toEqual(saved);
    expect(decodeTail(encodeV1(tailOf(0, 0, 0)))).toEqual(tailOf(0, 0, 0));
  });

  it('refuses a truncated or padded version 1 file', () => {
    const v1 = encodeV1(tailOf(3, 0, 0));
    expect(decodeTail(v1.slice(0, v1.length - 1))).toBeNull();
    const longer = new Uint8Array(v1.length + 4);
    longer.set(v1);
    expect(decodeTail(longer)).toBeNull();
  });

  it('decodes from a view with an offset', () => {
    const saved = tailOf(5, 10, 1, 6);
    const bytes = encodeTail(saved);
    const big = new Uint8Array(bytes.byteLength + 3);
    big.set(bytes, 3);
    expect(decodeTail(big.subarray(3))).toEqual(saved);
  });

  it('rejects wrong magic, version, stem count, truncated or inconsistent bytes', () => {
    const good = encodeTail(tailOf(4, 0, 0));
    const bad = (edit: (b: Uint8Array) => Uint8Array) => decodeTail(edit(good.slice()));
    expect(bad((b) => ((b[0] = 0x58), b))).toBeNull();
    expect(bad((b) => ((b[4] = 3), b))).toBeNull();
    expect(bad((b) => ((b[4] = 0), b))).toBeNull();
    expect(bad((b) => b.slice(0, b.length - 1))).toBeNull();
    expect(bad((b) => b.slice(0, 22))).toBeNull(); // a v2 header cut short
    expect(bad((b) => b.slice(0, 10))).toBeNull();
    expect(decodeTail(new Uint8Array(0))).toBeNull();
    expect(bad((b) => ((b[20] = 5), b))).toBeNull(); // length says 5, payload holds 4
    expect(bad((b) => ((b[8] = 6), b))).toBeNull(); // stem count says 6, payload holds 4
    expect(bad((b) => ((b[8] = 0), b))).toBeNull(); // no stems
    expect(bad((b) => ((b[8] = 0), (b[11] = 0x80), b))).toBeNull(); // a huge stem count
    const longer = new Uint8Array(good.length + 4);
    longer.set(good);
    expect(decodeTail(longer)).toBeNull();
  });

  it('refuses to encode a tail of the wrong shape', () => {
    const t = tailOf(3, 0, 0);
    expect(() => encodeTail({ ...t, tail: { ...t.tail, sums: [] } })).toThrow();
    expect(() => encodeTail({ ...t, tail: { ...t.tail, weights: new Float32Array(2) } })).toThrow();
    expect(() => encodeTail({ ...t, tail: { ...t.tail, sums: [t.tail.sums[0]!, [t.tail.sums[1]![0]!]] } })).toThrow(); // one channel
    expect(() => encodeTail({ ...t, tail: { ...t.tail, sums: [t.tail.sums[0]!, [new Float32Array(3), new Float32Array(2)]] } })).toThrow(); // ragged
    expect(() => encodeTail({ ...t, segment: -1 })).toThrow();
  });
});
