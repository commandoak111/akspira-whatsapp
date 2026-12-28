/** Pure toast helpers (unit-tested): kind inference, timing, stacking. */
export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface ToastAction { label: string; onClick: () => void }
export interface ToastInput {
  kind: ToastKind;
  title?: string;
  message: string;
  action?: ToastAction;
  /** ms; 0 = stay until closed. Defaults by kind. */
  durationMs?: number;
}

const ERROR_RE = /\b(failed|failure|error|could not|cannot|can't|invalid|reserved|blocked|denied|unavailable|not confirmed|rejected|expired|too many|already exists|must be|enter a valid|tick the|preview this exact|owner\/admin only|agents cannot)\b/i;
const WARNING_RE = /\b(offline|waking|wait|preview ready|nothing imported|not sent|opted out|paused|pending|short by|insufficient|kept in this browser|no reply|already exists\.|already saved|check the|before sending|not notified|disabled in production)\b/i;
const SUCCESS_RE = /\b(saved|created|deleted|updated|imported|applied|submitted|sent|synced|added|revoked|loaded|done|ready|moved to|opted back in|rescheduled|pushed to|pulled from|provisioned|pack created|invoice .* pending)\b/i;

/** Infer a sensible kind from existing plain-language status messages. */
export function classifyToast(message: string): ToastKind {
  const m = (message || '').trim();
  if (!m) return 'info';
  if (ERROR_RE.test(m)) return 'error';
  if (WARNING_RE.test(m)) return 'warning';
  if (SUCCESS_RE.test(m)) return 'success';
  return 'info';
}

export function toastDurationMs(kind: ToastKind, message: string): number {
  const base = kind === 'error' ? 8000 : kind === 'warning' ? 6500 : kind === 'success' ? 4500 : 5500;
  // Long explanations need reading time; cap so toasts never linger forever.
  return Math.min(12000, base + Math.max(0, message.length - 90) * 18);
}

export const TOAST_MAX_STACK = 4;

/** Dedupe identical kind+message; keep newest, cap the stack. */
export function pushToast<T extends { kind: ToastKind; message: string }>(stack: T[], next: T): T[] {
  const withoutDup = stack.filter((t) => !(t.kind === next.kind && t.message === next.message));
  return [...withoutDup, next].slice(-TOAST_MAX_STACK);
}

export const TOAST_TITLES: Record<ToastKind, string> = {
  success: 'Done',
  error: 'Something went wrong',
  warning: 'Please check',
  info: 'Update',
};
