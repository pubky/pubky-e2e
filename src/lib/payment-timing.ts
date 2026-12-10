import { notePaymentMilestone } from './videos';

/**
 * A payment step may take minutes. Five minutes is enough for several Paykit inbox polls
 * and for a regtest block to show up, and short enough that one stuck step cannot fill the job.
 * Slower than 30s is a pain point: the step still passes, and the summary warns.
 */
export function paymentStepWarnMs(): number {
  const value = Number(process.env.PAYMENT_STEP_WARN_MS ?? '30000');
  return Number.isFinite(value) && value > 0 ? value : 30_000;
}

export function paymentStepTimeoutMs(): number {
  const value = Number(process.env.PAYMENT_STEP_TIMEOUT_MS ?? '300000');
  return Number.isFinite(value) && value >= 10_000 ? value : 300_000;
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
  const seconds = Math.max(1, Math.ceil(stepMs / 1000));
  const fromStart = Math.max(0, Math.ceil(offsetMs / 1000));
  console.log(`${name}: ${seconds}s in this step, ${fromStart}s from the start of the wait.`);
}
