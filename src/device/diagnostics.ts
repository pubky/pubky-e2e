/**
 * Diagnostics-only Android page-source helpers for error messages and logs.
 * Never use these to decide pass/fail or control flow.
 */
const PAYMENT_CONTROL_IDS = [
  'GRAB',
  'SendConfirm',
  'SendConfirmToggleDetails',
  'PaymentRequestsBell',
  'PaymentRequestsSheet',
  'PaymentRequestConfirm',
  'PaymentRequestPreparing',
  'PaymentRequestDetailsPay',
  'SendSuccess',
  'SendFailure',
  'PaymentFailedToast',
] as const;

const RESTORE_CONTROL_IDS = [
  'TotalBalance-primary',
  'Send',
  'ActivityShort-0',
  'GetStartedButton',
  'ReceivedTransactionButton',
  'UsdtIntroDecline',
  'BackupIntroViewCancel',
  'HighBalanceSheetContinue',
  'BackgroundPaymentsIntro-later',
  'QuickpayIntro-button',
  'BackupIntroViewDescription',
  'TryAgainButton',
] as const;

async function diagnosticPageSource(): Promise<string> {
  try {
    return await driver.getPageSource();
  } catch {
    return '';
  }
}

export async function diagnosticVisiblePaymentControls(): Promise<string> {
  const xml = await diagnosticPageSource();
  const present: string[] = PAYMENT_CONTROL_IDS.filter((id) => xml.includes(id));
  if (/PaymentRequestPay-/.test(xml)) present.push('PaymentRequestPay');
  return present.length > 0 ? present.join(', ') : 'none';
}

export async function diagnosticVisibleRestoreControls(): Promise<string[]> {
  const xml = await diagnosticPageSource();
  return RESTORE_CONTROL_IDS.filter(
    (id) => xml.includes(`resource-id="${id}"`) || xml.includes(`content-desc="${id}"`),
  );
}
