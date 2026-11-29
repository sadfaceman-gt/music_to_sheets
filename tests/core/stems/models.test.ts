import { describe, expect, it } from 'vitest';
import { BUILT_IN_MODELS, MAX_STEMS, checkModelIo, defaultRole, displayOrder, parseManifest, stemModelOf } from '../../../src/core/stems/models.ts';
import type { ModelIo, ModelManifest } from '../../../src/core/stems/models.ts';

const HT = BUILT_IN_MODELS.htdemucs.manifest;
const HT6 = BUILT_IN_MODELS.htdemucs6.manifest;

// Shapes as onnxruntime reports them for the real files (tools/models/README.md, tests/separator-models.md).
const htdemucsIo: ModelIo = {
  inputs: [
    { name: 'input', shape: [1, 2, 343980] },
    { name: 'x', shape: [1, 4, 2048, 336] },
  ],
  outputs: [
    { name: 'output', shape: [1, 4, 4, 2048, 336] },
    { name: 'add_67', shape: [1, 4, 2, 343980] },
  ],
};
const htdemucs6Io: ModelIo = { inputs: [{ name: 'mix', shape: [1, 2, 343980] }], outputs: [{ name: 'stems', shape: [1, 6, 2, 343980] }] };
const roformerIo: ModelIo = {
  inputs: [
    { name: 'spec_real', shape: [1, 2, 1025, 345] },
    { name: 'spec_imag', shape: [1, 2, 1025, 345] },
  ],
  outputs: [
    { name: 'out_spec_real', shape: [1, 6, 2, 1025, 345] },
    { name: 'out_spec_imag', shape: [1, 6, 2, 1025, 345] },
  ],
};
const scnetIo: ModelIo = { inputs: [{ name: 'spectrogram', shape: [1, 4, 2049, 476] }], outputs: [{ name: 'separated', shape: [1, 4, 'Reshapeseparated_dim_2', 2049, 476] }] };

const manifest = (over: Partial<ModelManifest>): ModelManifest => ({ ...HT, stems: [...HT.stems], ...over });

describe('parseManifest', () => {
  it('accepts a minimal manifest, trims the name and fills in the defaults', () => {
    const raw = { name: '  My model ', kind: 'waveform', stems: ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] }; // facts-ok: stem names, not game instruments
    const r = parseManifest(raw);
    expect(r).toEqual({ ok: true, manifest: { name: 'My model', kind: 'waveform', stems: raw.stems, sampleRate: 44100, segmentSamples: 343980 } });
    if (r.ok) expect(r.manifest.stems).not.toBe(raw.stems);
  });

  it('accepts sampleRate and segmentSamples equal to the defaults, and ignores unknown keys', () => {
    const r = parseManifest({ name: 'x', kind: 'demucs-spectrogram', stems: ['a', 'b-2'], sampleRate: 44100, segmentSamples: 343980, author: 'me', extra: { deep: 1 } });
    expect(r).toEqual({ ok: true, manifest: { name: 'x', kind: 'demucs-spectrogram', stems: ['a', 'b-2'], sampleRate: 44100, segmentSamples: 343980 } });
  });

  it('accepts the built-in manifests', () => {
    expect(parseManifest(HT)).toEqual({ ok: true, manifest: HT });
    expect(parseManifest(HT6)).toEqual({ ok: true, manifest: HT6 });
  });

  it('refuses anything that is not an object', () => {
    for (const raw of [null, undefined, 3, 'text', [HT]]) {
      const r = parseManifest(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problems).toEqual(['The manifest must be a JSON object with "name", "kind" and "stems".']);
    }
  });

  it('lists every problem at once', () => {
    const r = parseManifest({ name: '   ', kind: 'roformer', stems: ['Vocals', 'drums', 'drums', 'original', 7], sampleRate: 48000, segmentSamples: 441000 }); // facts-ok: stem names, not game instruments
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems).toHaveLength(7);
    expect(r.problems[0]).toMatch(/"name"/);
    expect(r.problems[1]).toMatch(/"kind" must be one of "demucs-spectrogram", "waveform"/);
    expect(r.problems[2]).toMatch(/lower-case words.*"Vocals", 7\./); // facts-ok: stem names, not game instruments
    expect(r.problems[3]).toBe('"stems" has "drums" more than once.');
    expect(r.problems[4]).toMatch(/"original" can't be a stem name/);
    expect(r.problems[5]).toMatch(/"sampleRate" must be 44100/);
    expect(r.problems[6]).toMatch(/"segmentSamples" must be 343980/);
  });

  it('refuses missing, empty or non-list stems, and a name that is not text', () => {
    for (const stems of [undefined, [], 'drums', { 0: 'drums' }]) {
      const r = parseManifest({ name: 'x', kind: 'waveform', stems });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problems).toEqual([expect.stringMatching(/"stems" must list the stem names/)]);
    }
    const r = parseManifest({ name: 5, kind: 'waveform', stems: ['a'] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toEqual(['The manifest needs a "name" (text).']);
  });

  it('refuses stem names that are not lower-case words', () => {
    for (const bad of ['', 'Bass', 'lead vocals', '1st', '-x', 'a'.repeat(25), 'vocals_2']) { // facts-ok: stem names, not game instruments
      expect(parseManifest({ name: 'x', kind: 'waveform', stems: ['ok', bad] }).ok).toBe(false);
    }
    expect(parseManifest({ name: 'x', kind: 'waveform', stems: ['a'.repeat(24), 'x9-y'] }).ok).toBe(true);
  });

  it(`allows at most ${MAX_STEMS} stems`, () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
    expect(parseManifest({ name: 'x', kind: 'waveform', stems: names(MAX_STEMS) }).ok).toBe(true);
    const r = parseManifest({ name: 'x', kind: 'waveform', stems: names(MAX_STEMS + 1) });
    expect(r).toEqual({ ok: false, problems: [`"stems" lists 17 stems; at most 16.`] });
  });

  it('treats null sampleRate or segmentSamples as wrong, not as left out', () => {
    const r = parseManifest({ name: 'x', kind: 'waveform', stems: ['a'], sampleRate: null, segmentSamples: '343980' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems).toHaveLength(2);
  });

  it('never mutates its input', () => {
    const raw = { name: ' x ', kind: 'waveform', stems: ['b', 'a'], other: [1] };
    const copy = structuredClone(raw);
    Object.freeze(raw.stems);
    Object.freeze(raw);
    parseManifest(raw);
    parseManifest({ ...raw, stems: ['a', 'a'] });
    expect(raw).toEqual(copy);
  });
});

describe('checkModelIo', () => {
  it('accepts the real HT-Demucs and HT-Demucs 6 shapes', () => {
    expect(checkModelIo(HT, htdemucsIo)).toEqual([]);
    expect(checkModelIo(HT6, htdemucs6Io)).toEqual([]);
  });

  it('takes demucs-spectrogram outputs in any order, inputs only in order', () => {
    expect(checkModelIo(HT, { ...htdemucsIo, outputs: [...htdemucsIo.outputs].reverse() })).toEqual([]);
    const swapped = checkModelIo(HT, { ...htdemucsIo, inputs: [...htdemucsIo.inputs].reverse() });
    expect(swapped).toEqual(['Input 1 "x" is [1,4,2048,336]; expected [1,2,343980].', 'Input 2 "input" is [1,2,343980]; expected [1,4,2048,336].']);
  });

  it('ignores extra outputs', () => {
    expect(checkModelIo(HT6, { ...htdemucs6Io, outputs: [{ name: 'debug', shape: [3] }, ...htdemucs6Io.outputs] })).toEqual([]);
  });

  it('matches symbolic, null and -1 dims to anything', () => {
    const io: ModelIo = { inputs: [{ name: 'mix', shape: ['batch', 2, 'time'] }], outputs: [{ name: 'stems', shape: [null, 6, -1, 'time'] }] };
    expect(checkModelIo(HT6, io)).toEqual([]);
    const spec: ModelIo = {
      inputs: [
        { name: 'input', shape: [1, 2, 'n'] },
        { name: 'x', shape: ['b', 4, 2048, null] },
      ],
      outputs: [
        { name: 'output', shape: [1, 'S', 4, 2048, 336] },
        { name: 'add_67', shape: [1, 'S', 2, 'n'] },
      ],
    };
    expect(checkModelIo(HT, spec)).toEqual([]);
    // Symbolic dims don't change the rank.
    expect(checkModelIo(HT6, { inputs: [{ name: 'mix', shape: ['b', 'n'] }], outputs: htdemucs6Io.outputs })).not.toEqual([]);
  });

  it('says when the manifest lists 4 stems for a 6-stem model', () => {
    const four = manifest({ kind: 'waveform' });
    expect(checkModelIo(four, htdemucs6Io)).toEqual(['Output "stems" has 6 stems; the manifest lists 4.']);
    expect(checkModelIo(manifest({ stems: ['a', 'b'] }), htdemucsIo)).toEqual(['Output "output" has 4 stems; the manifest lists 2.', 'Output "add_67" has 4 stems; the manifest lists 2.']);
  });

  it('says when the kind is wrong for the file', () => {
    expect(checkModelIo(HT, htdemucs6Io)).toEqual([
      'The model has 1 input(s) ("mix" [1,2,343980]); a "demucs-spectrogram" model has 2: [1,2,343980] and [1,4,2048,336].',
      'No output is [1,4,4,2048,336] (4 stems in the manifest); the model\'s outputs are "stems" [1,6,2,343980].',
      'Output "stems" has 6 stems; the manifest lists 4.',
    ]);
    expect(checkModelIo(manifest({ kind: 'waveform' }), htdemucsIo)[0]).toMatch(/has 2 input\(s\).*a "waveform" model has 1/);
  });

  it('refuses the spectrogram-in BS-RoFormer with a clear reason', () => {
    const p = checkModelIo(manifest({ kind: 'waveform', stems: ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'] }), roformerIo); // facts-ok: stem names, not game instruments
    expect(p).toContain("No input takes the stereo waveform [1,2,343980]: models that take a spectrogram (such as BS-RoFormer or SCNet) can't run here yet.");
    expect(p.length).toBeGreaterThan(1);
    const q = checkModelIo(manifest({ stems: ['a', 'b', 'c', 'd', 'e', 'f'] }), roformerIo);
    expect(q).toContain('Input 1 "spec_real" is [1,2,1025,345]; expected [1,2,343980].');
    expect(q.some((s) => s.includes("can't run here yet"))).toBe(true);
  });

  it('refuses the spectrogram-in SCNet with a clear reason', () => {
    const p = checkModelIo(manifest({ kind: 'waveform' }), scnetIo);
    expect(p).toEqual([
      'Input 1 "spectrogram" is [1,4,2049,476]; expected [1,2,343980].',
      "No input takes the stereo waveform [1,2,343980]: models that take a spectrogram (such as BS-RoFormer or SCNet) can't run here yet.",
      'No output is [1,4,2,343980] (4 stems in the manifest); the model\'s outputs are "separated" [1,4,Reshapeseparated_dim_2,2049,476].',
    ]);
  });

  it('says when a model has no inputs or outputs', () => {
    const p = checkModelIo(HT6, { inputs: [], outputs: [] });
    expect(p[0]).toMatch(/has 0 input\(s\) \(none\)/);
    expect(p.at(-1)).toMatch(/outputs are none\.$/);
  });
});

describe('defaultRole, displayOrder, stemModelOf', () => {
  it('gives roles by name, harmony for anything else', () => {
    expect(['vocals', 'drums', 'bass', 'other', 'guitar', 'piano'].map(defaultRole)).toEqual(['lead', 'drums', 'bass', 'harmony', 'harmony', 'harmony']); // facts-ok: stem names, not game instruments
    expect(defaultRole('synth')).toBe('harmony');
    expect(defaultRole('constructor')).toBe('harmony');
    expect(defaultRole('toString')).toBe('harmony');
  });

  it('lists known stems first in display order, then the rest in model order', () => {
    expect(displayOrder(HT.stems)).toEqual(['vocals', 'drums', 'bass', 'other']); // facts-ok: stem names, not game instruments
    expect(displayOrder(HT6.stems)).toEqual(['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']); // facts-ok: stem names, not game instruments
    expect(displayOrder(['zeta', 'bass', 'alpha', 'vocals'])).toEqual(['vocals', 'bass', 'zeta', 'alpha']); // facts-ok: stem names, not game instruments
    expect(displayOrder([])).toEqual([]);
    const input = ['b', 'vocals'];
    displayOrder(input);
    expect(input).toEqual(['b', 'vocals']);
  });

  it('keeps only the stored fields of a model, deep-copied', () => {
    const m = stemModelOf(BUILT_IN_MODELS.htdemucs6);
    expect(m).toEqual({ id: 'htdemucs6', sha256: BUILT_IN_MODELS.htdemucs6.sha256, bytes: 284797240, manifest: HT6 });
    expect(Object.keys(m).sort()).toEqual(['bytes', 'id', 'manifest', 'sha256']);
    expect(m.manifest).not.toBe(HT6);
    expect(m.manifest.stems).not.toBe(HT6.stems);
  });
});
