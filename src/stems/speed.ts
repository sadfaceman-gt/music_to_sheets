/**
 * How long separating takes, for the model switch's warning (Design 7.3, M3b cycle 10): the last run's measured speed
 * on this device for that model and backend (localStorage, device data rather than project data), else a rough
 * figure per model and backend from cycle 9 and 10 measurements.
 */
import type { ModelId } from '../core/stems/models.ts';

export type Backend = 'webgpu' | 'wasm';

const KEY = 'mts.separationSpeed';

/**
 * Seconds of work per second of audio. HT-Demucs: WebGPU 0.24x, WASM 1.24x (whole of "No", 2026-11-28). HT-Demucs 6
 * and Custom: about 1.6 times HT-Demucs (a larger model; 3.9 s per 5.85 s segment stride on 6 CPU threads in Node).
 */
const ROUGH: Readonly<Record<ModelId, Record<Backend, number>>> = {
  htdemucs: { webgpu: 0.25, wasm: 1.25 },
  htdemucs6: { webgpu: 0.4, wasm: 2 },
  custom: { webgpu: 0.4, wasm: 2 },
};

type Speeds = Record<string, number>;

function read(storage: Storage | null): Speeds {
  try {
    const raw = storage?.getItem(KEY);
    const o: unknown = raw ? JSON.parse(raw) : null;
    return o && typeof o === 'object' ? (o as Speeds) : {};
  } catch {
    return {};
  }
}

function defaultStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** Records a finished run's speed (seconds of work per second of audio) for a model (by SHA-256) and backend. */
export function recordSpeed(sha256: string, backend: Backend, ratio: number, storage: Storage | null = defaultStorage()): void {
  if (!Number.isFinite(ratio) || ratio <= 0) return;
  const speeds = read(storage);
  speeds[`${sha256}:${backend}`] = ratio;
  try {
    storage?.setItem(KEY, JSON.stringify(speeds));
  } catch {
    // Storage full or blocked: the rough figure stays.
  }
}

/** Seconds to separate `audioSeconds` with a model on a backend. */
export function estimateSeconds(model: { id: ModelId; sha256: string }, backend: Backend, audioSeconds: number, storage: Storage | null = defaultStorage()): number {
  const measured = read(storage)[`${model.sha256}:${backend}`];
  const ratio = typeof measured === 'number' && measured > 0 ? measured : ROUGH[model.id][backend];
  return ratio * audioSeconds;
}
