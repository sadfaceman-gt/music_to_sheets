/** Words for the Stems step (M3a cycle 9, Design 4, 7). Pure. */
import { formatDuration } from '../analysis/format.ts';
import { BUILT_IN_MODELS } from '../core/stems/models.ts';
import type { ModelId } from '../core/stems/models.ts';
import type { MixerChannelId, StemRole } from '../core/stems/types.ts';

/** The model switch's choices with their one-line notes (M3b cycle 10, Design 7.3). */
export const MODEL_CHOICES: readonly { id: ModelId; label: string; note: string }[] = [
  { id: 'htdemucs', label: BUILT_IN_MODELS.htdemucs.label, note: 'Vocals, drums, bass and other. The default.' }, // facts-ok: stem names, not game instruments
  { id: 'htdemucs6', label: BUILT_IN_MODELS.htdemucs6.label, note: 'Adds guitar and piano stems; the piano stem bleeds' }, // facts-ok: stem names, not game instruments
  { id: 'custom', label: 'Custom', note: 'Your own HT-Demucs-shaped ONNX model and its manifest' },
];

/** "1:12 separated, 0:36 to go"; "All 1:48 separated"; "Nothing separated yet". */
export function separatedText(separatedSec: number, totalSec: number): string {
  const toGo = Math.max(0, totalSec - separatedSec);
  if (separatedSec <= 0.5) return 'Nothing separated yet';
  if (toGo <= 0.5) return `All ${formatDuration(totalSec)} separated`;
  return `${formatDuration(separatedSec)} separated, ${formatDuration(toGo)} to go`;
}

/** Bytes as megabytes with one decimal: 180534758 -> "180.5 MB". */
export function mbText(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`; // facts-ok: bytes per megabyte
}

/** "12.3 MB of 180.5 MB". */
export function downloadText(received: number, total: number): string {
  return `${mbText(received)} of ${mbText(total)}`;
}

/** "About 1:05 left", "Less than a second left", or "Estimating time left…" before the first segment. */
export function etaText(etaSeconds: number | null): string {
  if (etaSeconds === null || !Number.isFinite(etaSeconds)) return 'Estimating time left…';
  if (etaSeconds < 1) return 'Less than a second left';
  return `About ${formatDuration(Math.max(1, etaSeconds))} left`;
}

export function backendText(backend: 'webgpu' | 'wasm'): string {
  return backend === 'webgpu' ? 'Running on WebGPU' : 'Running on WASM (CPU)';
}

export const ROLE_NAMES: Readonly<Record<StemRole, string>> = {
  lead: 'Lead',
  counterMelody: 'Counter-melody',
  harmony: 'Harmony',
  bass: 'Bass', // facts-ok: arrangement role name
  drums: 'Drums',
  ignore: 'Ignore',
};

const KNOWN_CHANNEL_NAMES: Readonly<Record<string, string>> = {
  original: 'Original',
  vocals: 'Vocals',
  drums: 'Drums',
  bass: 'Bass', // facts-ok: stem name
  guitar: 'Guitar', // facts-ok: stem name
  piano: 'Piano', // facts-ok: stem name
  other: 'Other',
};

/** A mixer channel's name: the known stems by name, any other stem capitalised ("lead-vocals" -> "Lead vocals"). */
export function channelName(id: MixerChannelId): string {
  const known = KNOWN_CHANNEL_NAMES[id];
  if (known) return known;
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A rough duration for the switch warning: "less than half a minute", "about a minute", "about 4 minutes". */
export function aboutText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'a while';
  if (seconds < 30) return 'less than half a minute';
  if (seconds < 90) return 'about a minute';
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} minutes`;
  return `about ${formatDuration(seconds)}`;
}

/** The switch warning (Design 7.3): "Switch to X? This deletes the separated stems of Y (12.3 MB). Separating again takes about 2 minutes." */
export function switchWarningText(toLabel: string, fromLabel: string, bytes: number, seconds: number): string {
  return `Switch to ${toLabel}? This deletes the separated stems of ${fromLabel} (${mbText(bytes)}). Separating again takes ${aboutText(seconds)}.`;
}

/** "Segment 2 of 3, range 1 of 2": the segment being run (done + 1, capped at the total). */
export function segmentText(segmentsDone: number, segmentsTotal: number, rangeIndex: number, rangeCount: number): string {
  const seg = `Segment ${Math.min(segmentsDone + 1, segmentsTotal)} of ${segmentsTotal}`;
  return rangeCount > 1 ? `${seg}, range ${rangeIndex + 1} of ${rangeCount}` : seg;
}
