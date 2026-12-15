export type UnauthorizedAction = 'refresh' | 'retry' | 'auth';

// 同一页面内的刷新单飞：并发 401 共用同一次刷新请求，
// 避免多个请求用同一个 refresh token 同时调用网关触发重放撤销。
export function createRefreshCoordinator(refresh: () => Promise<boolean>) {
  let inFlight: Promise<boolean> | null = null;
  return {
    run(): Promise<boolean> {
      if (inFlight) return inFlight;
      const task = (async () => refresh())().finally(() => {
        inFlight = null;
      });
      inFlight = task;
      return task;
    }
  };
}

// 请求收到 401 时，如果并发请求已经把访问令牌换成新的，直接重试即可，
// 不要再用同名过期令牌重复刷新，避免连续轮换或被网关判为重放。
export function resolveUnauthorizedAction(
  currentAccessToken: string | null,
  usedAccessToken: string
): UnauthorizedAction {
  if (currentAccessToken === null) return 'auth';
  return currentAccessToken === usedAccessToken ? 'refresh' : 'retry';
}
