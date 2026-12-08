import type { ChainablePromiseElement } from 'webdriverio';

export function elementById(selector: string): ChainablePromiseElement;
export function tap(testId: string, options?: { timeout?: number }): Promise<void>;
export function typeText(testId: string, text: string): Promise<void>;
export function confirmInputOnKeyboard(): Promise<void>;
export function swipeFullScreen(
  direction: 'up' | 'down' | 'left' | 'right',
  options?: { upStartYPercent?: number; upEndYPercent?: number },
): Promise<void>;
export function completeOnboarding(options?: { enableUsdt?: boolean }): Promise<void>;
export function enterAddressViaScanPrompt(
  address: string,
  options?: { acceptCameraPermission?: boolean },
): Promise<void>;
export function getSeed(options?: { readBeforeReveal?: boolean }): Promise<string>;
