import type { QuickTalkApi } from '../../shared/types';

declare global {
  interface Window {
    quicktalk: QuickTalkApi;
  }
}

export {};
