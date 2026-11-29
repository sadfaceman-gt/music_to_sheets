import { describe, expect, it } from 'vitest';
import { BUILT_IN_MODELS } from '../../src/core/stems/models.ts';
import { emptyStems } from '../../src/core/stems/ranges.ts';
import { appliedGains, channelIds } from '../../src/stems/mixer.ts';
import { estimateSeconds, recordSpeed } from '../../src/stems/speed.ts';
import { aboutText, channelName, MODEL_CHOICES, switchWarningText } from '../../src/stems/stemsText.ts';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

describe('mixer channels for any stem set', () => {
  it('lists the original, then the stems in display order', () => {
    expect(channelIds(BUILT_IN_MODELS.htdemucs.manifest.stems)).toEqual(['original', 'vocals', 'drums', 'bass', 'other']); // facts-ok: stem names, not game instruments
    expect(channelIds(BUILT_IN_MODELS.htdemucs6.manifest.stems)).toEqual(['original', 'vocals', 'drums', 'bass', 'guitar', 'piano', 'other']); // facts-ok: stem names, not game instruments
    expect(channelIds(['zeta', 'vocals', 'alpha'])).toEqual(['original', 'vocals', 'zeta', 'alpha']);
  });

  it('applies mute and solo over six stems', () => {
    const s = emptyStems(BUILT_IN_MODELS.htdemucs6);
    const mixer = { ...s.mixer, piano: { mute: false, solo: true, volume: 0.5 }, guitar: { mute: true, solo: true, volume: 1 } }; // facts-ok: stem names, not game instruments
    const g = appliedGains(mixer);
    expect(Object.keys(g).sort()).toEqual(['bass', 'drums', 'guitar', 'original', 'other', 'piano', 'vocals']); // facts-ok: stem names, not game instruments
    expect(g['piano']).toBe(0.5);
    expect(g['guitar']).toBe(0);
    expect(g['vocals']).toBe(0);
    expect(g['original']).toBe(0);
  });
});

describe('model switch words', () => {
  it('names known stems and capitalises others', () => {
    expect(channelName('original')).toBe('Original');
    expect(channelName('piano')).toBe('Piano'); // facts-ok: stem names, not game instruments
    expect(channelName('lead-vocals')).toBe('Lead vocals');
    expect(channelName('my_stem')).toBe('My stem');
  });

  it('has the three choices with their notes', () => {
    expect(MODEL_CHOICES.map((c) => c.id)).toEqual(['htdemucs', 'htdemucs6', 'custom']);
    expect(MODEL_CHOICES[1]!.note).toBe('Adds guitar and piano stems; the piano stem bleeds'); // facts-ok: stem names, not game instruments
    expect(MODEL_CHOICES[2]!.note).toBe('Your own HT-Demucs-shaped ONNX model and its manifest');
  });

  it('writes the warning', () => {
    expect(switchWarningText('HT-Demucs 6 (Experimental)', 'HT-Demucs', 12_345_678, 130)).toBe(
      'Switch to HT-Demucs 6 (Experimental)? This deletes the separated stems of HT-Demucs (12.3 MB). Separating again takes about 2 minutes.',
    );
    expect(aboutText(10)).toBe('less than half a minute');
    expect(aboutText(60)).toBe('about a minute');
    expect(aboutText(Number.NaN)).toBe('a while');
  });
});

describe('separation speed', () => {
  it('uses a rough figure until a run is measured, then the measured speed', () => {
    const st = memoryStorage();
    const m = BUILT_IN_MODELS.htdemucs6;
    expect(estimateSeconds(m, 'wasm', 100, st)).toBe(200);
    recordSpeed(m.sha256, 'wasm', 1.5, st);
    expect(estimateSeconds(m, 'wasm', 100, st)).toBe(150);
    expect(estimateSeconds(m, 'webgpu', 100, st)).toBe(40);
    recordSpeed(m.sha256, 'wasm', Number.NaN, st);
    expect(estimateSeconds(m, 'wasm', 100, st)).toBe(150);
  });
});
