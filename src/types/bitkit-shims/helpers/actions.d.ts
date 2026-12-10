import type { ChainablePromiseElement } from 'webdriverio';

export function elementById(selector: string): ChainablePromiseElement;
export function tap(testId: string, options?: { timeout?: number }): Promise<void>;
export function typeText(testId: string, text: string): Promise<void>;
export function confirmInputOnKeyboard(): Promise<void>;
export function swipeFullScreen(
  direction: 'up' | 'down' | 'left' | 'right',
  options?: {
    downStartYPercent?: number;
    downEndYPercent?: number;
    upStartYPercent?: number;
    upEndYPercent?: number;
    durationMs?: number;
  },
): Promise<void>;
export function completeOnboarding(options?: { enableUsdt?: boolean }): Promise<void>;
export function restoreWallet(
  seed: string,
  options?: {
    passphrase?: string;
    expectQuickPayTimedSheet?: boolean;
    expectBackupSheet?: boolean;
    expectBackGroundPaymentsSheet?: boolean;
    reinstall?: boolean;
  },
): Promise<void>;
export function enterAddressViaScanPrompt(
  address: string,
  options?: { acceptCameraPermission?: boolean },
): Promise<void>;
export function getSeed(options?: { readBeforeReveal?: boolean }): Promise<string>;
export function getClipboardPlaintext(): Promise<string>;
export function getTotalBalance(): Promise<number>;
export function getReceiveAddress(which?: 'bitcoin' | 'lightning'): Promise<string>;
export function dragOnElement(
  testId: string,
  direction?: 'up' | 'down' | 'left' | 'right',
  percent?: number,
): Promise<void>;
