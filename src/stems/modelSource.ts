/**
 * Where the Stems step fetches a built-in model (M3a cycle 9; per model since M3b cycle 10): the registry's URL, or a
 * URL the e2e tests set through the test hook (kept in sessionStorage so it survives a reload in the same tab).
 */
import { BUILT_IN_MODELS } from '../core/stems/models.ts';
import type { BuiltInModel } from '../core/stems/models.ts';

const KEY_PREFIX = 'mts.test.modelUrl.';

export function modelUrl(id: BuiltInModel['id']): string {
  const url = BUILT_IN_MODELS[id].url;
  try {
    return sessionStorage.getItem(KEY_PREFIX + id) ?? url;
  } catch {
    return url;
  }
}

export function setModelUrlOverride(url: string | null, id: BuiltInModel['id'] = 'htdemucs'): void {
  try {
    if (url === null) sessionStorage.removeItem(KEY_PREFIX + id);
    else sessionStorage.setItem(KEY_PREFIX + id, url);
  } catch {
    // Storage blocked: the default URL stays.
  }
}
