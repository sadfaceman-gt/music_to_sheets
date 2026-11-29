/**
 * The tail file's bytes (src/core/stems/files.ts): which segment it follows, and the overlap tail. Pure.
 *
 * Layout version 2 (M3b cycle 10, any stem count; little-endian): magic "MTST", u32 version 2, u32 stem count S,
 * u32 segment index, u32 tail start, u32 tail length n, then n float32 weights, then S stems x 2 channels x n float32
 * sums (the model's manifest.stems order, left then right).
 *
 * Version 1 (M3a cycle 9, still read): magic "MTST", u32 version 1, u32 segment index, u32 tail start, u32 tail
 * length n, n weights, then 4 stems (HT-Demucs's drums, bass, other, vocals) x 2 channels x n sums.
 *
 * decodeTail doesn't know the model: the caller checks that `tail.sums.length` is its model's stem count and starts
 * the range again when it isn't.
 */
import type { OverlapTail } from './types.ts';

export interface SavedTail {
  /** The segment this tail follows: the next run starts at segment + 1. */
  segment: number;
  tail: OverlapTail;
}

const MAGIC = 'MTST';
const VERSION = 2;
const HEADER_BYTES = 24;
const V1_HEADER_BYTES = 20;
const V1_STEMS = 4;
const CHANNELS = 2;

const isU32 = (x: number) => Number.isInteger(x) && x >= 0 && x <= 0xffffffff;
const payloadBytes = (stems: number, n: number) => 4 * n * (1 + stems * CHANNELS);

/** Throws when the tail is not S >= 1 stems x 2 channels of `weights.length` samples (a programming error). */
export function encodeTail(saved: SavedTail): Uint8Array<ArrayBuffer> {
  const { segment, tail } = saved;
  const n = tail.weights.length;
  const stems = tail.sums.length;
  if (!isU32(segment) || !isU32(tail.start)) throw new Error('encodeTail: segment and start must be u32');
  if (stems === 0 || tail.sums.some((row) => row.length !== CHANNELS || row.some((a) => a.length !== n))) {
    throw new Error(`encodeTail: sums must be S >= 1 x ${CHANNELS} x ${n}`);
  }
  const buf = new ArrayBuffer(HEADER_BYTES + payloadBytes(stems, n));
  const v = new DataView(buf);
  for (let i = 0; i < 4; i++) v.setUint8(i, MAGIC.charCodeAt(i));
  v.setUint32(4, VERSION, true);
  v.setUint32(8, stems, true);
  v.setUint32(12, segment, true);
  v.setUint32(16, tail.start, true);
  v.setUint32(20, n, true);
  let o = HEADER_BYTES;
  const put = (a: Float32Array) => {
    for (let i = 0; i < n; i++, o += 4) v.setFloat32(o, a[i]!, true);
  };
  put(tail.weights);
  for (const row of tail.sums) for (const a of row) put(a);
  return new Uint8Array(buf);
}

/** null when the bytes are not a valid tail file (then the range starts again from segment 0). */
export function decodeTail(bytes: Uint8Array): SavedTail | null {
  if (bytes.byteLength < V1_HEADER_BYTES) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < 4; i++) if (v.getUint8(i) !== MAGIC.charCodeAt(i)) return null;
  const version = v.getUint32(4, true);
  let stems: number;
  let o: number;
  if (version === 1) {
    stems = V1_STEMS;
    o = 8;
  } else if (version === VERSION) {
    if (bytes.byteLength < HEADER_BYTES) return null;
    stems = v.getUint32(8, true);
    if (stems === 0) return null;
    o = 12;
  } else return null;
  const segment = v.getUint32(o, true);
  const start = v.getUint32(o + 4, true);
  const n = v.getUint32(o + 8, true);
  o += 12;
  if (bytes.byteLength !== o + payloadBytes(stems, n)) return null;
  const take = () => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++, o += 4) a[i] = v.getFloat32(o, true);
    return a;
  };
  const weights = take();
  const sums: Float32Array[][] = [];
  for (let t = 0; t < stems; t++) {
    const row: Float32Array[] = [];
    for (let c = 0; c < CHANNELS; c++) row.push(take());
    sums.push(row);
  }
  return { segment, tail: { start, sums, weights } };
}
