import type { BrowserFiles } from './browser-files.js';

/** The common page transport used by Electron guests and extension-owned Chrome tabs. */
export interface BrowserPage {
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
  debugger: {
    on(event: string, listener: (...args: any[]) => void): unknown;
    isAttached(): boolean;
    attach(version: string): void | Promise<void>;
    sendCommand(method: string, params?: object, session?: string): Promise<any>;
  };
  getURL(): string;
  getTitle(): string;
  getOSProcessId(): number | undefined;
  isDestroyed(): boolean;
  isLoadingMainFrame(): boolean;
  focus(): void;
  isFocused(): boolean;
  stop(): void;
  loadURL(url: string): Promise<unknown>;
  reload(): void | Promise<unknown>;
  navigationHistory: {
    canGoBack(): boolean | Promise<boolean>;
    canGoForward(): boolean | Promise<boolean>;
    goBack(): void | Promise<unknown>;
    goForward(): void | Promise<unknown>;
  };
  capturePage(
    rect?: undefined,
    options?: object,
  ): Promise<{
    toPNG(): Buffer;
    getSize(): { width: number; height: number };
  }>;
}
export type BrowserFileAdapter = Pick<BrowserFiles, 'pickUpload' | 'accept' | 'execute'>;
