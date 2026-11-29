/**
 * The model switch above the model panel (M3b cycle 10, Design 7.3): HT-Demucs, HT-Demucs 6 (Experimental) or
 * Custom, a one-line note each. Disabled while a separation runs (the run has to finish or be cancelled first).
 */
import type { ModelId } from '../core/stems/models.ts';
import { MODEL_CHOICES } from './stemsText.ts';

interface Props {
  /** The choice shown as picked (the project's model, or Custom while picking a custom file). */
  value: ModelId;
  disabled: boolean;
  onPick: (id: ModelId) => void;
}

export function ModelSwitch({ value, disabled, onPick }: Props) {
  return (
    <fieldset data-testid="model-switch" data-value={value} disabled={disabled} className="space-y-1 rounded border border-slate-700 bg-slate-900 p-3">
      <legend className="px-1 text-sm font-semibold text-slate-300">Model</legend>
      {MODEL_CHOICES.map((c) => (
        <label key={c.id} className={`flex items-baseline gap-2 text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
          <input type="radio" name="stems-model" data-testid={`model-choice-${c.id}`} value={c.id} checked={value === c.id} onChange={() => onPick(c.id)} />
          <span className="text-slate-200">{c.label}</span>
          <span className="text-slate-400">{c.note}</span>
        </label>
      ))}
      {disabled && <p className="text-xs text-slate-500">Cancel the separation to switch model.</p>}
    </fieldset>
  );
}

interface DialogProps {
  text: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The switch warning (Design 7.3): Switch deletes the current model's stems; Cancel keeps everything. */
export function SwitchDialog({ text, onConfirm, onCancel }: DialogProps) {
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="switch-dialog-text" data-testid="switch-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <div className="max-w-md space-y-3 rounded border border-slate-600 bg-slate-900 p-4 shadow-xl">
        <p id="switch-dialog-text" data-testid="switch-dialog-text" className="text-sm text-slate-200">
          {text}
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" data-testid="switch-cancel" className="rounded bg-slate-800 px-3 py-1 text-sm hover:bg-slate-700" onClick={onCancel} autoFocus>
            Cancel
          </button>
          <button type="button" data-testid="switch-confirm" className="rounded bg-rose-700 px-3 py-1 text-sm hover:bg-rose-600" onClick={onConfirm}>
            Switch
          </button>
        </div>
      </div>
    </div>
  );
}
