/**
 * The project's model on the Stems step (M3a cycle 9, Design 7.1; any model since M3b cycle 10, Design 7.3).
 * Built-ins: cached, downloading (pause, resume, retry), or loaded from a file the user picked. Custom: on this device
 * (OPFS, by SHA-256) or missing, then loaded again from the same file. The bytes aren't kept: separation reads them
 * when it starts.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StemModel } from '../core/stems/models.ts';
import { DemucsModelError } from '../ml/demucs/model.ts';
import type { DemucsModelErrorCode } from '../ml/demucs/model.ts';
import { builtInFromFile, builtInOf, downloadBuiltIn, isBuiltInCached, readCustom, storeCustom } from './modelApi.ts';
import { mbText } from './stemsText.ts';

export type ModelState =
  | { kind: 'checking' }
  | { kind: 'absent' }
  | { kind: 'ready' }
  | { kind: 'downloading'; received: number; total: number; retrying: boolean }
  | { kind: 'paused'; received: number; total: number }
  | { kind: 'loadingFile' }
  /** A Custom model whose file isn't on this device. */
  | { kind: 'missing' }
  | { kind: 'error'; code: DemucsModelErrorCode | 'unknown' | 'different'; message: string };

export interface ModelControls {
  model: StemModel;
  state: ModelState;
  download(): void;
  pause(): void;
  loadFile(file: File): void;
  recheck(): void;
}

function errorState(e: unknown): ModelState {
  if (e instanceof DemucsModelError) return { kind: 'error', code: e.code, message: e.message };
  return { kind: 'error', code: 'unknown', message: e instanceof Error ? e.message : String(e) };
}

export function useModel(model: StemModel): ModelControls {
  const [state, setState] = useState<ModelState>({ kind: 'checking' });
  const abort = useRef<AbortController | null>(null);
  const last = useRef<{ received: number; total: number }>({ received: 0, total: model.bytes });
  const pausing = useRef(false);
  const live = useRef(model);
  useLayoutEffect(() => {
    live.current = model;
  });
  const key = `${model.id}:${model.sha256}`;
  // A new model shows "checking" from its first render (state adjusted during render, not in the effect).
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setState({ kind: 'checking' });
  }

  /** Looks for the model on this device; the answer lands unless a newer check, a model change or an unmount came first. */
  const checkSeq = useRef(0);
  const check = useCallback(() => {
    const seq = ++checkSeq.current;
    const m = live.current;
    const b = builtInOf(m);
    const found = b ? isBuiltInCached(b) : readCustom(m.sha256, m.bytes).then((x) => x !== null);
    found.then(
      (ok) => seq === checkSeq.current && setState(ok ? { kind: 'ready' } : { kind: b ? 'absent' : 'missing' }),
      () => seq === checkSeq.current && setState({ kind: b ? 'absent' : 'missing' }),
    );
  }, []);
  const recheck = useCallback(() => {
    setState({ kind: 'checking' });
    check();
  }, [check]);

  // A new model (switch): stop a download, forget its progress and look again.
  useEffect(() => {
    abort.current?.abort();
    abort.current = null;
    pausing.current = false;
    last.current = { received: 0, total: live.current.bytes };
    check();
    const seq = checkSeq;
    return () => {
      seq.current++;
    };
  }, [check, key]);
  useEffect(() => () => abort.current?.abort(), []);

  const download = useCallback(() => {
    const b = builtInOf(live.current);
    if (!b) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    pausing.current = false;
    const seq = ++checkSeq.current;
    setState({ kind: 'downloading', received: last.current.received, total: last.current.total, retrying: false });
    downloadBuiltIn(b, ac.signal, (p) => {
      if (ac.signal.aborted) return;
      last.current = { received: p.receivedBytes, total: p.totalBytes };
      setState({ kind: 'downloading', received: p.receivedBytes, total: p.totalBytes, retrying: p.retrying });
    }).then(
      () => {
        if (abort.current === ac) abort.current = null;
        if (seq === checkSeq.current) setState({ kind: 'ready' });
      },
      (e: unknown) => {
        if (abort.current === ac) abort.current = null;
        if (seq !== checkSeq.current) return;
        const aborted = pausing.current || ac.signal.aborted || (e instanceof DemucsModelError && e.code === 'aborted');
        if (aborted && pausing.current) setState({ kind: 'paused', ...last.current });
        else if (!aborted) setState(errorState(e));
      },
    );
  }, []);

  const pause = useCallback(() => {
    pausing.current = true;
    abort.current?.abort();
    setState({ kind: 'paused', ...last.current });
  }, []);

  const loadFile = useCallback((file: File) => {
    abort.current?.abort();
    pausing.current = false;
    const m = live.current;
    const b = builtInOf(m);
    const seq = ++checkSeq.current;
    setState({ kind: 'loadingFile' });
    const done = b
      ? builtInFromFile(b, file).then(() => ({ kind: 'ready' }) as ModelState)
      : storeCustom(file).then((s): ModelState => {
          if (s.sha256 === m.sha256) return { kind: 'ready' };
          // Not the project's file. It stays stored: another project may use it.
          return { kind: 'error', code: 'different', message: `That isn't the same file: ${m.manifest.name} is ${mbText(m.bytes)} with SHA-256 ${m.sha256.slice(0, 12)}…; this one is ${mbText(s.bytes)}, ${s.sha256.slice(0, 12)}….` };
        });
    done.then(
      (s) => seq === checkSeq.current && setState(s),
      (e: unknown) => seq === checkSeq.current && setState(errorState(e)),
    );
  }, []);

  return { model, state, download, pause, loadFile, recheck };
}
