/**
 * Picking a Custom model (M3b cycle 10, Design 7.3): an ONNX file and its manifest (a JSON file that fills the form,
 * or the form itself: name, kind, stem names in output order). Check and use stores the file in OPFS under its
 * SHA-256, reads the model's inputs and outputs and checks them against the manifest; any problem is shown and the
 * model isn't used.
 */
import { useState } from 'react';
import { checkModelIo, MODEL_KINDS, parseManifest } from '../core/stems/models.ts';
import type { ModelKind, StemModel } from '../core/stems/models.ts';
import { inspect, readCustom, storeCustom } from './modelApi.ts';
import { mbText } from './stemsText.ts';

const button = 'rounded bg-slate-800 px-3 py-1 text-sm hover:bg-slate-700 disabled:opacity-40';
const STEMS_PLACEHOLDER = 'drums, bass, other, vocals'; // facts-ok: stem names, not game instruments
const field = 'rounded bg-slate-800 px-2 py-0.5 text-sm';

type Check = { state: 'idle' } | { state: 'checking' } | { state: 'problems'; problems: string[] };

interface Props {
  disabled: boolean;
  /** A model that passed every check. */
  onAccept: (model: StemModel) => void;
  /** Problems of the last check (test hook). */
  onProblems?: (problems: string[]) => void;
}

/** A refused file stays stored (OPFS, by SHA-256): another project may use the same file with its own manifest. */
export function CustomModelPicker({ disabled, onAccept, onProblems }: Props) {
  const [onnx, setOnnx] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ModelKind>('demucs-spectrogram');
  const [stems, setStems] = useState('');
  const [extra, setExtra] = useState<Record<string, unknown>>({});
  const [check, setCheck] = useState<Check>({ state: 'idle' });

  const fail = (problems: string[]) => {
    setCheck({ state: 'problems', problems });
    onProblems?.(problems);
  };

  const readManifest = async (file: File) => {
    let raw: unknown;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      fail([`${file.name} isn't JSON.`]);
      return;
    }
    const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    if (typeof o['name'] === 'string') setName(o['name']);
    if ((MODEL_KINDS as readonly unknown[]).includes(o['kind'])) setKind(o['kind'] as ModelKind);
    if (Array.isArray(o['stems'])) setStems(o['stems'].map(String).join(', '));
    const rest: Record<string, unknown> = {};
    if ('sampleRate' in o) rest['sampleRate'] = o['sampleRate'];
    if ('segmentSamples' in o) rest['segmentSamples'] = o['segmentSamples'];
    setExtra(rest);
    const parsed = parseManifest(raw);
    if (!parsed.ok) fail(parsed.problems);
    else setCheck({ state: 'idle' });
  };

  const checkAndUse = async () => {
    const parsed = parseManifest({
      name,
      kind,
      stems: stems
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => s !== ''),
      ...extra,
    });
    const problems = parsed.ok ? [] : [...parsed.problems];
    if (!onnx) problems.push('Pick the model\'s ONNX file.');
    if (!parsed.ok || !onnx) {
      fail(problems);
      return;
    }
    setCheck({ state: 'checking' });
    try {
      const stored = await storeCustom(onnx);
      const bytes = await readCustom(stored.sha256, stored.bytes);
      if (!bytes) throw new Error('The model file could not be read back from this device\'s storage.');
      const io = await inspect(bytes);
      const ioProblems = checkModelIo(parsed.manifest, io);
      if (ioProblems.length > 0) {
        fail(ioProblems);
        return;
      }
      setCheck({ state: 'idle' });
      onProblems?.([]);
      onAccept({ id: 'custom', sha256: stored.sha256, bytes: stored.bytes, manifest: parsed.manifest });
    } catch (e) {
      fail([`The model could not be read: ${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const busy = disabled || check.state === 'checking';
  return (
    <section data-testid="custom-model" data-state={check.state} className="space-y-2 rounded border border-slate-700 bg-slate-900 p-3 text-sm">
      <h3 className="font-semibold text-slate-300">Custom model</h3>
      <p className="text-slate-400">
        An HT-Demucs-shaped ONNX file (kind "demucs-spectrogram" like HT-Demucs, or "waveform" like HT-Demucs 6) and a manifest: its name, kind and stem names in output order. The file stays on this device; you are responsible for its licence.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className={`${button} cursor-pointer ${busy ? 'pointer-events-none opacity-40' : ''}`}>
          ONNX file
          <input
            type="file"
            data-testid="custom-onnx"
            accept=".onnx"
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              setOnnx(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
        </label>
        <span data-testid="custom-onnx-name" className="text-slate-400">
          {onnx ? `${onnx.name} (${mbText(onnx.size)})` : 'No file picked'}
        </span>
        <label className={`${button} cursor-pointer ${busy ? 'pointer-events-none opacity-40' : ''}`}>
          Manifest (JSON)
          <input
            type="file"
            data-testid="custom-manifest"
            accept=".json,application/json"
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void readManifest(f);
            }}
          />
        </label>
      </div>
      <div className="grid max-w-lg grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
        <label htmlFor="custom-name">Name</label>
        <input id="custom-name" data-testid="custom-name" className={field} value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="custom-kind">Kind</label>
        <select id="custom-kind" data-testid="custom-kind" className={field} value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as ModelKind)}>
          {MODEL_KINDS.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        <label htmlFor="custom-stems">Stems</label>
        <input id="custom-stems" data-testid="custom-stems" className={field} placeholder={STEMS_PLACEHOLDER} value={stems} disabled={busy} onChange={(e) => setStems(e.target.value)} />
      </div>
      <button type="button" data-testid="custom-use" className={button} disabled={busy} onClick={() => void checkAndUse()}>
        {check.state === 'checking' ? 'Checking the model…' : 'Check and use'}
      </button>
      {check.state === 'problems' && (
        <ul data-testid="custom-problems" role="alert" className="list-disc space-y-0.5 rounded border border-rose-800 bg-rose-950 p-2 pl-6 text-rose-100">
          {check.problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
