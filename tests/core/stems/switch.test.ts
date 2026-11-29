import { describe, expect, it } from 'vitest';
import { coveragePieces, emptyStems, normalizeStems, reconcileRanges, storedStemBytes, switchModel } from '../../../src/core/stems/ranges.ts';
import { BUILT_IN_MODELS, stemModelOf } from '../../../src/core/stems/models.ts';
import type { StemModel } from '../../../src/core/stems/models.ts';
import { segmentPlan } from '../../../src/core/stems/segments.ts';
import { STEM_SAMPLE_RATE } from '../../../src/core/stems/types.ts';
import type { ProjectStems, RangeStatus, StemRange } from '../../../src/core/stems/types.ts';

const S = STEM_SAMPLE_RATE;
const DUR = 100 * S;
const HT = BUILT_IN_MODELS.htdemucs;
const HT6 = BUILT_IN_MODELS.htdemucs6;
const SIX = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano']; // facts-ok: stem names, not game instruments
const CUSTOM: StemModel = { id: 'custom', sha256: 'c'.repeat(64), bytes: 1000, manifest: { name: 'Mine', kind: 'waveform', stems: ['lead-vox', 'rest'], sampleRate: 44100, segmentSamples: 343980 } };

function range(id: number, startSec: number, endSec: number, status: RangeStatus = 'done', segmentsDone?: number): StemRange {
  const lengthSamples = (endSec - startSec) * S;
  const segmentsTotal = segmentPlan(lengthSamples).length;
  return { id, startSample: startSec * S, lengthSamples, segmentsTotal, segmentsDone: segmentsDone ?? (status === 'done' ? segmentsTotal : 0), status };
}

function stemsOf(model: StemModel, ranges: StemRange[]): ProjectStems {
  return { ...emptyStems(model), modelSha256: model.sha256, ranges, nextRangeId: Math.max(0, ...ranges.map((r) => r.id)) + 1 };
}

const deepFreeze = <T>(x: T): T => {
  if (typeof x === 'object' && x !== null) {
    Object.values(x).forEach(deepFreeze);
    Object.freeze(x);
  }
  return x;
};

describe('emptyStems(model)', () => {
  it('defaults to HT-Demucs with its four stems', () => {
    const e = emptyStems();
    expect(e.model).toEqual(stemModelOf(HT));
    expect(e.roles).toEqual({ vocals: 'lead', drums: 'drums', bass: 'bass', other: 'harmony' });
    expect(Object.keys(e.mixer)).toEqual(['original', ...HT.manifest.stems]);
    expect(e).toMatchObject({ modelSha256: null, ranges: [], nextRangeId: 1, backend: null });
  });

  it('gives a 6-stem model six roles and seven channels at full volume', () => {
    const e = emptyStems(HT6);
    expect(e.model).toEqual(stemModelOf(HT6));
    expect(e.model).not.toHaveProperty('url');
    expect(e.roles).toEqual({ drums: 'drums', bass: 'bass', other: 'harmony', vocals: 'lead', guitar: 'harmony', piano: 'harmony' }); // facts-ok: stem names, not game instruments
    expect(Object.keys(e.mixer)).toEqual(['original', ...SIX]);
    for (const ch of Object.values(e.mixer)) expect(ch).toEqual({ mute: false, solo: false, volume: 1 });
  });

  it('copies the model, so editing the stems never touches the registry', () => {
    const e = emptyStems(HT6);
    e.model.manifest.stems.push('x');
    expect(HT6.manifest.stems).toEqual(SIX);
  });
});

describe('switchModel', () => {
  it('drops every range, keeps the original channel and counts on from nextRangeId', () => {
    const before = stemsOf(HT, [range(1, 0, 10), range(4, 20, 30, 'partial', 1), range(5, 40, 50, 'pending')]);
    before.nextRangeId = 9;
    before.mixer['original'] = { mute: true, solo: false, volume: 0.3 };
    before.mixer['vocals'] = { mute: false, solo: true, volume: 0.7 };
    before.roles['other'] = 'ignore';
    before.backend = 'webgpu';
    const snapshot = structuredClone(before);
    deepFreeze(before);
    const { stems, dropped } = switchModel(before, HT6);
    expect(before).toEqual(snapshot);
    expect(dropped).toEqual(snapshot.ranges);
    expect(dropped[0]).not.toBe(before.ranges[0]);
    expect(stems.ranges).toEqual([]);
    expect(stems.nextRangeId).toBe(9);
    expect(stems.modelSha256).toBeNull();
    expect(stems.backend).toBeNull();
    expect(stems.model).toEqual(stemModelOf(HT6));
    expect(stems.mixer['original']).toEqual({ mute: true, solo: false, volume: 0.3 });
    expect(stems.mixer['original']).not.toBe(before.mixer['original']);
    expect(stems.mixer['vocals']).toEqual({ mute: false, solo: false, volume: 1 }); // fresh for the new model
    expect(stems.roles['other']).toBe('harmony');
    expect(Object.keys(stems.mixer)).toEqual(['original', ...SIX]);
  });

  it('switches to a custom model and back', () => {
    const { stems: custom } = switchModel(emptyStems(), CUSTOM);
    expect(custom.roles).toEqual({ 'lead-vox': 'harmony', rest: 'harmony' });
    expect(Object.keys(custom.mixer)).toEqual(['original', 'lead-vox', 'rest']);
    const { stems: back, dropped } = switchModel(custom, HT);
    expect(dropped).toEqual([]);
    expect(back).toEqual(emptyStems(HT));
  });
});

describe('storedStemBytes', () => {
  it('is zero with nothing separated, and counts started ranges only', () => {
    expect(storedStemBytes(emptyStems())).toBe(0);
    const stems = stemsOf(HT, [range(1, 0, 10), range(2, 20, 30, 'partial', 1), range(3, 40, 50, 'pending')]);
    expect(storedStemBytes(stems)).toBe(2 * 4 * (44 + 4 * 10 * S));
  });

  it('scales with the model stem count', () => {
    const ranges = [range(1, 0, 10)];
    expect(storedStemBytes(stemsOf(HT6, ranges))).toBe(6 * (44 + 4 * 10 * S));
    expect(storedStemBytes(stemsOf(CUSTOM, ranges))).toBe(2 * (44 + 4 * 10 * S));
  });

  it('a whole 3-minute song with HT-Demucs is about 127 MB', () => {
    expect(storedStemBytes(stemsOf(HT, [range(1, 0, 180)]))).toBe(4 * (44 + 4 * 180 * S));
  });
});

describe('normalizeStems', () => {
  it('leaves a complete record as it is (a copy)', () => {
    const e = emptyStems(HT6);
    const n = normalizeStems(e);
    expect(n).toEqual(e);
    expect(n).not.toBe(e);
    expect(n.mixer).not.toBe(e.mixer);
    expect(n.model.manifest.stems).not.toBe(e.model.manifest.stems);
  });

  it('adds missing roles and channels, keeps the user\'s, drops stray ones, keeps the original', () => {
    const stems: ProjectStems = {
      ...emptyStems(HT6),
      roles: { vocals: 'counterMelody', synth: 'lead' }, // facts-ok: stem names, not game instruments
      mixer: { guitar: { mute: true, solo: false, volume: 0.4 }, gone: { mute: false, solo: true, volume: 1 } }, // facts-ok: stem names, not game instruments
    };
    const snapshot = structuredClone(stems);
    deepFreeze(stems);
    const n = normalizeStems(stems);
    expect(stems).toEqual(snapshot);
    expect(n.roles).toEqual({ drums: 'drums', bass: 'bass', other: 'harmony', vocals: 'counterMelody', guitar: 'harmony', piano: 'harmony' }); // facts-ok: stem names, not game instruments
    expect(Object.keys(n.mixer)).toEqual(['original', ...SIX]);
    expect(n.mixer['original']).toEqual({ mute: false, solo: false, volume: 1 });
    expect(n.mixer['guitar']).toEqual({ mute: true, solo: false, volume: 0.4 }); // facts-ok: stem names, not game instruments
    expect(n.mixer).not.toHaveProperty('gone');
  });

  it('keeps the ranges and everything else', () => {
    const stems = { ...stemsOf(HT, [range(1, 0, 10)]), backend: 'wasm' as const };
    const n = normalizeStems(stems);
    expect(n.ranges).toEqual(stems.ranges);
    expect(n.ranges[0]).not.toBe(stems.ranges[0]);
    expect(n).toMatchObject({ modelSha256: HT.sha256, nextRangeId: 2, backend: 'wasm' });
  });

  it('does not take a role or channel from the object prototype', () => {
    const odd: StemModel = { ...CUSTOM, manifest: { ...CUSTOM.manifest, stems: ['constructor', 'tostring'] } };
    const n = normalizeStems({ ...emptyStems(odd), roles: {}, mixer: {} });
    expect(n.roles).toEqual({ constructor: 'harmony', tostring: 'harmony' });
    expect(n.mixer['constructor']).toEqual({ mute: false, solo: false, volume: 1 });
  });
});

describe('reconcileRanges and coveragePieces with any model', () => {
  it('runs a 6-stem model like HT-Demucs and keeps its roles and mixer', () => {
    const before = stemsOf(HT6, [range(1, 10, 20)]);
    before.roles['piano'] = 'lead'; // facts-ok: stem names, not game instruments
    const { stems, dropped, toRun } = reconcileRanges(before, [{ start: 10, end: 25 }], HT6.sha256, DUR);
    expect(dropped).toEqual([]);
    expect(stems.model).toEqual(before.model);
    expect(stems.roles).toEqual(before.roles);
    expect(stems.mixer).toEqual(before.mixer);
    expect(toRun.map((r) => [r.startSample, r.startSample + r.lengthSamples])).toEqual([[18 * S, 25 * S]]);
    expect(coveragePieces(stems, [{ start: 10 * S, end: 25 * S }])).toEqual([{ start: 10 * S, end: 20 * S, rangeId: 1 }]);
  });

  it('a different model SHA-256 drops every range of a 6-stem model', () => {
    const before = stemsOf(HT6, [range(1, 10, 20), range(2, 30, 40, 'partial', 1), range(3, 50, 60, 'pending')]);
    const { stems, dropped, toRun } = reconcileRanges(before, [{ start: 10, end: 20 }], CUSTOM.sha256, DUR);
    expect(dropped).toEqual(before.ranges);
    expect(stems.modelSha256).toBe(CUSTOM.sha256);
    expect(stems.ranges).toEqual([range(4, 10, 20, 'pending')]);
    expect(toRun).toEqual(stems.ranges);
    expect(coveragePieces(stems, [{ start: 0, end: DUR }])).toEqual([]);
  });

  it('after switchModel the scope runs again with new ids', () => {
    const { stems: switched } = switchModel(stemsOf(HT, [range(1, 0, 10), range(2, 10, 20)]), HT6);
    const { stems, toRun } = reconcileRanges(switched, [{ start: 0, end: 20 }], HT6.sha256, DUR);
    expect(toRun.map((r) => r.id)).toEqual([3]);
    expect(stems.model).toEqual(stemModelOf(HT6));
  });
});
