import type { SeparationScope } from '../core/plan/types.ts';
import type { StemModel } from '../core/stems/models.ts';
import type { MixerChannelId, ProjectStems, SeparationProgress } from '../core/stems/types.ts';

/** A separation run as the Stems step saw it (for Playwright). */
export interface StemsRunInfo {
  state: 'idle' | 'running' | 'done' | 'cancelled' | 'error';
  /** Range ids handed to the worker, with the segmentsDone each had when the run started. */
  started: { rangeId: number; segmentsDone: number }[];
  /** onSegmentSaved calls of this run, in order: [rangeId, segmentsDone]. */
  saved: [number, number][];
  /** The first progress the worker posted in this run, and the latest. */
  firstProgress: SeparationProgress | null;
  progress: SeparationProgress | null;
  backend: 'webgpu' | 'wasm' | null;
  /** Why the run moved from WebGPU to WASM (SeparationOutcome.fallbackReason), or null. */
  fallback: string | null;
  error: string | null;
}

/** Snapshots set by the Stems step while mounted (used by Playwright). */
export interface MtsStemsHook {
  getStems(): ProjectStems;
  getScope(): SeparationScope | null;
  /** Forces the separation backend (e2e uses 'wasm'); null = automatic. */
  setBackend(backend: 'webgpu' | 'wasm' | null): void;
  /**
   * Serves a built-in model from another URL (kept in sessionStorage for this tab, per model id, default 'htdemucs');
   * null = the registry's URL. Re-checks the cache.
   */
  setModelUrl(url: string | null, id?: 'htdemucs' | 'htdemucs6'): void;
  getModelState(): string;
  /** The project's model (stems.model). */
  getModel(): StemModel;
  /** The open switch warning (the model it would switch to and its text), or null. */
  getSwitchDialog(): { model: StemModel; text: string } | null;
  /** Problems the Custom picker's last check showed (empty when none). */
  getCustomProblems(): string[];
  getRun(): StemsRunInfo;
  /** The mixer: gains actually applied (from the GainNodes once playing), playing, song position (seconds) or null. */
  getMixer(): { gains: Record<MixerChannelId, number>; playing: boolean; position: number | null };
  /** The separated pieces of the scope (seconds). */
  getPieces(): { rangeId: number; start: number; end: number }[];
}

declare global {
  interface Window {
    __mtsStems?: MtsStemsHook;
  }
}
