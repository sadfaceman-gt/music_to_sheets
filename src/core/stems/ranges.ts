/**
 * Which stretches of the song are separated, and which still need to be (M3a cycle 9, Design 6 separation scope,
 * Design 7.4). Pure.
 *
 * Rules (Log cycle 9 Scope details, "plan edits keep separated ranges"):
 * - The scope is separationScope(plan, ctx).ranges (seconds; repeat instances already left out).
 * - A different model (modelSha256) makes every range stale: they are all dropped and the scope runs again.
 * - A range is kept while it intersects the scope (done, partial or pending). A range that no longer intersects it
 *   is dropped (its OPFS files are deleted by the caller: `dropped`).
 * - What the kept ranges don't cover becomes new pending ranges, each extended by up to CONTEXT_SAMPLES into its
 *   neighbours (and clipped to the song) so its edges have the music around them; ranges may then overlap.
 * - Playback and later stages read the stems through coveragePieces: for each part of the scope, the range that
 *   holds it; where two ranges overlap, the switch is at the middle of the overlap.
 */
import { segmentPlan } from './segments.ts';
import { BUILT_IN_MODELS, defaultRole, stemModelOf } from './models.ts';
import type { StemModel } from './models.ts';
import { FRAME_BYTES, WAV_HEADER_BYTES } from './files.ts';
import { STEM_SAMPLE_RATE } from './types.ts';
import type { MixerChannel, MixerChannelId, ProjectStems, StemRange, StemRole } from './types.ts';

/** Seconds of context a new range takes from its separated neighbours (the scope's own margin, Design 6). */
export const CONTEXT_SECONDS = 2;
export const CONTEXT_SAMPLES = CONTEXT_SECONDS * STEM_SAMPLE_RATE;

/** A stretch of the source in samples, [start, end). */
export interface SampleSpan {
  start: number;
  end: number;
}

const channel = (): MixerChannel => ({ mute: false, solo: false, volume: 1 });

/** No stems yet for `model` (default HT-Demucs): default roles, every mixer channel at full volume, nothing muted or soloed. */
export function emptyStems(model: StemModel = BUILT_IN_MODELS.htdemucs): ProjectStems {
  const stems = model.manifest.stems;
  const mixer: Record<MixerChannelId, MixerChannel> = { original: channel() };
  const roles: Record<string, StemRole> = {};
  for (const s of stems) {
    mixer[s] = channel();
    roles[s] = defaultRole(s);
  }
  return { model: stemModelOf(model), modelSha256: null, ranges: [], nextRangeId: 1, roles, mixer, backend: null };
}

/**
 * A stored record made whole (parseProject calls it after validation): every stem of `stems.model` has a role (its
 * own, else defaultRole) and a mixer channel (its own, else full volume); 'original' always has a channel; roles and
 * channels of stems the model doesn't have are dropped. Keys follow the model's stem order ('original' first in the
 * mixer). Inputs are not mutated.
 */
export function normalizeStems(stems: ProjectStems): ProjectStems {
  const own = <T>(rec: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(rec, k) ? rec[k] : undefined);
  const mixer: Record<MixerChannelId, MixerChannel> = { original: { ...(own(stems.mixer, 'original') ?? channel()) } };
  const roles: Record<string, StemRole> = {};
  for (const s of stems.model.manifest.stems) {
    mixer[s] = { ...(own(stems.mixer, s) ?? channel()) };
    roles[s] = own(stems.roles, s) ?? defaultRole(s);
  }
  return { ...stems, model: stemModelOf(stems.model), ranges: stems.ranges.map((r) => ({ ...r })), roles, mixer };
}

/**
 * Switching to another model (Design 7.3, decided 2026-11-28): every range is dropped (the caller deletes their
 * files after the user confirmed the warning), roles and mixer channels start fresh for the new model's stems
 * (the original's channel is kept). nextRangeId keeps counting so file names never repeat; modelSha256 and backend
 * go back to null (nothing separated yet). Inputs are not mutated.
 */
export function switchModel(stems: ProjectStems, model: StemModel): { stems: ProjectStems; dropped: StemRange[] } {
  const fresh = emptyStems(model);
  fresh.mixer['original'] = { ...(stems.mixer['original'] ?? fresh.mixer['original']!) };
  return { stems: { ...fresh, nextRangeId: stems.nextRangeId }, dropped: stems.ranges.map((r) => ({ ...r })) };
}

/**
 * Bytes the separated stems take in OPFS: what a switch frees. A started range (partial or done) has one WAV per stem
 * of the model, written at the range's full length up front (files.ts); pending ranges have no files yet. The small
 * tail files are left out.
 */
export function storedStemBytes(stems: ProjectStems): number {
  const n = stems.model.manifest.stems.length;
  return stems.ranges.filter((r) => r.status !== 'pending').reduce((sum, r) => sum + n * (WAV_HEADER_BYTES + FRAME_BYTES * r.lengthSamples), 0);
}

/** Seconds to samples at 44.1 kHz, rounded, inside [0, durationSamples]. */
export function toSamples(seconds: number, durationSamples: number): number {
  return Math.max(0, Math.min(durationSamples, Math.round(seconds * STEM_SAMPLE_RATE)));
}

/** A new pending range over a span. */
export function pendingRange(id: number, span: SampleSpan): StemRange {
  const lengthSamples = span.end - span.start;
  return { id, startSample: span.start, lengthSamples, segmentsTotal: segmentPlan(lengthSamples).length, segmentsDone: 0, status: 'pending' };
}

export interface Reconciled {
  stems: ProjectStems;
  /** Ranges no longer needed (or stale): delete their files. */
  dropped: StemRange[];
  /** Ranges that still need segments, in song order (pending or partial). */
  toRun: StemRange[];
}

/**
 * Applies the rules above. `scope` in seconds (separationScope), `durationSamples` the source's length at 44.1 kHz.
 * Inputs are not mutated.
 */
export function reconcileRanges(stems: ProjectStems, scope: readonly { start: number; end: number }[], modelSha256: string, durationSamples: number): Reconciled {
  const spans = mergeSpans(scope.map((r) => ({ start: toSamples(r.start, durationSamples), end: toSamples(r.end, durationSamples) })));
  const stale = stems.modelSha256 !== modelSha256;
  const kept: StemRange[] = [];
  const dropped: StemRange[] = [];
  for (const r of stems.ranges) {
    const span = rangeSpan(r);
    if (!stale && spans.some((s) => overlaps(s, span))) kept.push(cloneRange(r));
    else dropped.push(cloneRange(r));
  }

  // The kept ranges as disjoint blocks, and what of the scope they leave uncovered.
  const blocks = mergeSpans(kept.map(rangeSpan));
  const gaps = spans.flatMap((s) => subtract(s, blocks));

  // How far a gap may reach into the block on each side: up to CONTEXT_SAMPLES, split at the block's middle when a gap
  // reaches into it from both sides, so new ranges never overlap each other.
  let nextRangeId = stems.nextRangeId;
  const added: StemRange[] = [];
  for (const g of gaps) {
    const left = blocks.find((b) => b.end === g.start);
    const right = blocks.find((b) => b.start === g.end);
    let start = g.start;
    let end = g.end;
    if (left) {
      const len = left.end - left.start;
      const shared = gaps.some((o) => o.end === left.start);
      start = g.start - Math.min(CONTEXT_SAMPLES, shared ? len - Math.floor(len / 2) : len);
    }
    if (right) {
      const len = right.end - right.start;
      const shared = gaps.some((o) => o.start === right.end);
      end = g.end + Math.min(CONTEXT_SAMPLES, shared ? Math.floor(len / 2) : len);
    }
    start = Math.max(0, start);
    end = Math.min(durationSamples, end);
    added.push(pendingRange(nextRangeId++, { start, end }));
  }

  const ranges = [...kept, ...added].sort((a, b) => a.startSample - b.startSample || a.id - b.id);
  const toRun = ranges.filter((r) => r.status !== 'done');
  return { stems: { ...structuredClone(stems), modelSha256, ranges, nextRangeId }, dropped, toRun };
}

const cloneRange = (r: StemRange): StemRange => ({ ...r });
const rangeSpan = (r: StemRange): SampleSpan => ({ start: r.startSample, end: r.startSample + r.lengthSamples });
const overlaps = (a: SampleSpan, b: SampleSpan) => a.start < b.end && b.start < a.end;

/** Sorted, non-empty, with overlapping or touching spans joined. */
function mergeSpans(spans: readonly SampleSpan[]): SampleSpan[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  const out: SampleSpan[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** The parts of `span` no block covers (blocks sorted and disjoint). */
function subtract(span: SampleSpan, blocks: readonly SampleSpan[]): SampleSpan[] {
  const out: SampleSpan[] = [];
  let pos = span.start;
  for (const b of blocks) {
    if (b.end <= pos) continue;
    if (b.start >= span.end) break;
    if (b.start > pos) out.push({ start: pos, end: b.start });
    pos = Math.max(pos, b.end);
    if (pos >= span.end) break;
  }
  if (pos < span.end) out.push({ start: pos, end: span.end });
  return out;
}

/** One stretch of the scope read from one range: source samples [start, end) come from range `rangeId`. */
export interface CoveragePiece extends SampleSpan {
  rangeId: number;
}

/**
 * The pieces that cover `scope` (samples) from the done ranges, in order; gaps where nothing done covers the scope
 * are left out. Overlaps switch at their middle (rounded down). A done range lying wholly inside the ones before it
 * (in song order) adds nothing. Inputs are not mutated.
 */
export function coveragePieces(stems: ProjectStems, scope: readonly SampleSpan[]): CoveragePiece[] {
  // Who owns each sample: done ranges in song order, each later one taking over at the middle of its overlap.
  const done = stems.ranges
    .filter((r) => r.status === 'done' && r.lengthSamples > 0)
    .sort((a, b) => a.startSample - b.startSample || a.startSample + a.lengthSamples - (b.startSample + b.lengthSamples) || a.id - b.id);
  const owners: CoveragePiece[] = [];
  for (const r of done) {
    const start = r.startSample;
    const end = start + r.lengthSamples;
    const last = owners[owners.length - 1];
    const coveredEnd = last ? last.end : -Infinity;
    if (end <= coveredEnd) continue;
    if (start >= coveredEnd) {
      owners.push({ start, end, rangeId: r.id });
      continue;
    }
    const mid = Math.floor((start + coveredEnd) / 2);
    while (owners.length > 0 && owners[owners.length - 1]!.start >= mid) owners.pop();
    const prev = owners[owners.length - 1];
    if (prev) prev.end = Math.min(prev.end, mid);
    owners.push({ start: mid, end, rangeId: r.id });
  }

  const out: CoveragePiece[] = [];
  for (const s of mergeSpans(scope)) {
    for (const o of owners) {
      const start = Math.max(s.start, o.start);
      const end = Math.min(s.end, o.end);
      if (end <= start) continue;
      const last = out[out.length - 1];
      if (last && last.rangeId === o.rangeId && last.end === start) last.end = end;
      else out.push({ start, end, rangeId: o.rangeId });
    }
  }
  return out;
}
