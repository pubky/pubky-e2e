import { logStepPass, notePaymentMilestone } from './videos';

/**
 * Payment step bounds. Slower than 30s is a pain point: the step still passes, and the summary warns.
 * Tight per-step timeouts ensure a wedged run fails fast instead of stacking multi-minute waits.
 */
export const PAYMENT_REQUEST_TIMEOUT_MS = 180_000;
export const PAYMENT_SLIDER_TIMEOUT_MS = 90_000;
export const PAYMENT_SUCCESS_TIMEOUT_MS = 90_000;
export const ORDER_PAID_TIMEOUT_MS = 60_000;

export function paymentStepWarnMs(): number {
  const value = Number(process.env.PAYMENT_STEP_WARN_MS ?? '30000');
  return Number.isFinite(value) && value > 0 ? value : 30_000;
}

export function paymentStepTimeoutMs(defaultMs = PAYMENT_REQUEST_TIMEOUT_MS): number {
  const raw = process.env.PAYMENT_STEP_TIMEOUT_MS;
  if (!raw) return defaultMs;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 10_000 ? Math.min(value, defaultMs) : defaultMs;
}

export function recordPaymentStep(
  name: string,
  originMs: number,
  stepStartedAtMs: number,
  excerpt: string[],
): void {
  const stepMs = Date.now() - stepStartedAtMs;
  const offsetMs = Date.now() - originMs;
  notePaymentMilestone(name, offsetMs, stepMs, excerpt);
  logStepPass(name, stepMs, `from start ${Math.max(0, Math.ceil(offsetMs / 1000))}s`);
}
