import type { RefreshOutcome } from './sessionPolicy.js';

// 同一进程内的刷新单飞：并发 401 共用同一次刷新请求，
// 避免多个请求用同一个 refresh token 同时调用网关触发重放撤销。
export function createRefreshCoordinator(refresh: () => Promise<RefreshOutcome>) {
  let inFlight: Promise<RefreshOutcome> | null = null;
  return {
    run(): Promise<RefreshOutcome> {
      if (inFlight) return inFlight;
      const task = (async () => refresh())().finally(() => {
        inFlight = null;
      });
      inFlight = task;
      return task;
    }
  };
}
