// The incremental SHA-256 against node:crypto, in one piece and in odd chunk sizes.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Sha256 } from '../../../src/ml/demucs/sha256.ts';

const data = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 2654435761) >>> 24);
const ref = (u: Uint8Array): string => createHash('sha256').update(u).digest('hex');

describe('Sha256', () => {
  it('matches node:crypto for lengths around the block and padding edges', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000, 70_001]) {
      const u = data(n);
      expect(new Sha256().update(u).hex()).toBe(ref(u));
    }
  });

  it('gives the same hash fed in chunks', () => {
    const u = data(200_003);
    for (const size of [1, 7, 63, 64, 65, 4096, 65_537]) {
      const h = new Sha256();
      for (let at = 0; at < u.length; at += size) h.update(u.subarray(at, at + size));
      expect(h.hex()).toBe(ref(u));
    }
  });

  it('refuses updates after the digest, and hex() can be read twice', () => {
    const h = new Sha256().update(data(10));
    const a = h.hex();
    expect(h.hex()).toBe(a);
    expect(() => h.update(data(1))).toThrow();
  });
});
