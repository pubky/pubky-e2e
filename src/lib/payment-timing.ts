import { logStepPass, notePaymentMilestone } from './videos';

function envTimeoutMs(name: string, defaultMs: number): number {
  const raw = process.env[name];
  if (!raw) return defaultMs;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 10_000 ? value : defaultMs;
}

/**
 * Payment step bounds. Slower than 30s is warned as a pain point while the step still passes.
 * Generous configurable timeouts accommodate observed Paykit delivery and SendConfirmation latency
 * without retries; genuine error screens fail fast immediately.
 */
export const PAYMENT_REQUEST_TIMEOUT_MS = envTimeoutMs('PAYMENT_REQUEST_TIMEOUT_MS', 720_000);
export const PAYMENT_SLIDER_TIMEOUT_MS = envTimeoutMs('PAYMENT_SLIDER_TIMEOUT_MS', 720_000);
export const PAYMENT_SUCCESS_TIMEOUT_MS = envTimeoutMs('PAYMENT_SUCCESS_TIMEOUT_MS', 300_000);
export const ORDER_PAID_TIMEOUT_MS = envTimeoutMs('ORDER_PAID_TIMEOUT_MS', 300_000);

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
  extraNote?: string,
): void {
  const stepMs = Date.now() - stepStartedAtMs;
  const offsetMs = Date.now() - originMs;
  notePaymentMilestone(name, offsetMs, stepMs, excerpt);
  const fromStart = `from start ${Math.max(0, Math.ceil(offsetMs / 1000))}s`;
  const detail = extraNote ? `${fromStart}; ${extraNote}` : fromStart;
  logStepPass(name, stepMs, detail);
}
