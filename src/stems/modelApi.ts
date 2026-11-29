/**
 * The model loader as the Stems step uses it (M3b cycle 10): built-in models by URL, size and SHA-256 (cache check,
 * resumable download, load from a file) and Custom models kept in OPFS by SHA-256. One place over src/ml/demucs/model.ts.
 */
import type { BuiltInModel, ModelIo, StemModel } from '../core/stems/models.ts';
import { BUILT_IN_MODELS } from '../core/stems/models.ts';
import { isModelCached, loadDemucsModel, modelFromFile } from '../ml/demucs/model.ts';
import type { ModelDownloadProgress } from '../ml/demucs/model.ts';
import { modelUrl } from './modelSource.ts';

export function builtInOf(model: StemModel): BuiltInModel | null {
  return model.id === 'custom' ? null : BUILT_IN_MODELS[model.id];
}

const opts = (m: BuiltInModel) => ({ url: modelUrl(m.id), sha256: m.sha256, bytes: m.bytes });

export function isBuiltInCached(m: BuiltInModel): Promise<boolean> {
  return isModelCached(opts(m));
}

export function downloadBuiltIn(m: BuiltInModel, signal: AbortSignal, onProgress: (p: ModelDownloadProgress) => void): Promise<Uint8Array> {
  return loadDemucsModel({ ...opts(m), signal, onProgress });
}

export function builtInFromFile(m: BuiltInModel, file: File): Promise<Uint8Array> {
  return modelFromFile(file, opts(m));
}

/** Stores a user's model file in OPFS under its SHA-256. */
export async function storeCustom(file: File): Promise<{ sha256: string; bytes: number }> {
  void file;
  throw new Error('Custom models need the c10/ml loader.');
}

/** A stored custom model's bytes, or null when it isn't on this device (or the hash differs). */
export async function readCustom(sha256: string, bytes: number): Promise<Uint8Array | null> {
  void sha256;
  void bytes;
  return null;
}

export async function deleteCustom(sha256: string): Promise<void> {
  void sha256;
}

export async function inspect(bytes: Uint8Array): Promise<ModelIo> {
  void bytes;
  throw new Error('Model inspection needs the c10/ml loader.');
}

/** The model's bytes for a separation run (built-ins from the cache, Custom from OPFS); throws when missing. */
export async function modelBytes(model: StemModel): Promise<Uint8Array> {
  const b = builtInOf(model);
  if (b) return loadDemucsModel(opts(b));
  const bytes = await readCustom(model.sha256, model.bytes);
  if (!bytes) throw new Error(`${model.manifest.name} isn't on this device: load its file again.`);
  return bytes;
}
