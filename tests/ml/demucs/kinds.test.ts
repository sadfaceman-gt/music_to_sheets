// runSegment for both model kinds and 4 or 6 stems (M3b cycle 10), with a fake session: inputs fed, outputs found by
// shape, stems in the model's output order, cut to the segment's length.
import { describe, expect, it, vi } from 'vitest';
import { SEGMENT_SAMPLES } from '../../../src/core/stems/types.ts';
import { MODEL_SPEC_BINS, MODEL_SPEC_FRAMES, runSegment } from '../../../src/ml/demucs/processor.ts';
import type { SegmentSession } from '../../../src/ml/demucs/processor.ts';

vi.setConfig({ testTimeout: 60_000 });

const N = SEGMENT_SAMPLES;
/** Output value for stem t, channel c, sample i: distinct per stem and channel. */
const val = (t: number, c: number, i: number): number => t * 10 + c + (i % 7) * 1e-3;

function fakeSession(inputNames: string[], outputs: Record<string, number[]>, seen: Record<string, { data: Float32Array; dims: number[] }>): SegmentSession {
  return {
    inputNames,
    outputNames: Object.keys(outputs),
    tensor: (data, dims) => ({ data, dims }),
    async run(feeds) {
      for (const [k, v] of Object.entries(feeds)) seen[k] = v as { data: Float32Array; dims: number[] };
      const out: Record<string, { data: Float32Array; dims: number[] }> = {};
      for (const [name, dims] of Object.entries(outputs)) {
        const size = dims.reduce((a, b) => a * b, 1);
        const data = new Float32Array(size);
        if (dims.length === 4) {
          const [, S, C, L] = dims as [number, number, number, number];
          for (let t = 0; t < S; t++) for (let c = 0; c < C; c++) for (let i = 0; i < L; i++) data[(t * C + c) * L + i] = val(t, c, i);
        }
        out[name] = { data, dims };
      }
      return out;
    },
  } as SegmentSession;
}

const ramp = (n: number, k: number): Float32Array => Float32Array.from({ length: n }, (_, i) => k + i * 1e-6);

describe('runSegment: waveform models', () => {
  for (const S of [4, 6]) {
    it(`${S} stems: feeds mix [1,2,N] and returns the stems in output order, cut`, async () => {
      const seen: Record<string, { data: Float32Array; dims: number[] }> = {};
      const session = fakeSession(['mix'], { other_out: [1, 3, N], stems: [1, S, 2, N] }, seen);
      const length = 120_000;
      const out = await runSegment(session, ramp(length + 50, 0.1), ramp(length + 50, 0.2), { length }, { kind: 'waveform', stems: S });
      expect(seen['mix']!.dims).toEqual([1, 2, N]);
      const mix = seen['mix']!.data;
      expect(mix[0]).toBeCloseTo(0.1, 6);
      expect(mix[N]).toBeCloseTo(0.2, 6);
      expect(mix[length]).toBe(0); // zero-padded past the segment
      expect(mix[N + length]).toBe(0);
      expect(out.length).toBe(S);
      for (let t = 0; t < S; t++) {
        for (let c = 0; c < 2; c++) {
          expect(out[t]![c]!.length).toBe(length);
          expect(out[t]![c]![0]).toBeCloseTo(val(t, c, 0), 4); // float32
          expect(out[t]![c]![length - 1]).toBeCloseTo(val(t, c, length - 1), 4);
        }
      }
    });
  }

  it("throws when no output has the manifest's stem count", async () => {
    const session = fakeSession(['mix'], { stems: [1, 4, 2, N] }, {});
    await expect(runSegment(session, ramp(10, 0), ramp(10, 0), { length: 10 }, { kind: 'waveform', stems: 6 })).rejects.toThrow(/\[1,6,2,N\]/);
  });
});

describe('runSegment: demucs-spectrogram models', () => {
  for (const S of [4, 6]) {
    it(`${S} stems: feeds waveform and spectrogram, sums a zero frequency branch, keeps order`, async () => {
      const seen: Record<string, { data: Float32Array; dims: number[] }> = {};
      const session = fakeSession(['input', 'x'], { output: [1, S, 4, MODEL_SPEC_BINS, MODEL_SPEC_FRAMES], add_67: [1, S, 2, N] }, seen);
      const length = 5_000;
      const out = await runSegment(session, ramp(length, 0.1), ramp(length, 0.2), { length }, { kind: 'demucs-spectrogram', stems: S });
      expect(seen['input']!.dims).toEqual([1, 2, N]);
      expect(seen['x']!.dims).toEqual([1, 4, MODEL_SPEC_BINS, MODEL_SPEC_FRAMES]);
      expect(out.length).toBe(S);
      for (let t = 0; t < S; t++) {
        for (let c = 0; c < 2; c++) {
          expect(out[t]![c]!.length).toBe(length);
          expect(out[t]![c]![3]).toBeCloseTo(val(t, c, 3), 4); // frequency branch is all zeros
        }
      }
    });
  }
});
