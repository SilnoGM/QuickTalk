export type RefreshOutcome = 'ok' | 'auth' | 'network';
export type UnauthorizedAction = 'refresh' | 'retry' | 'auth';

// 只有网关明确返回 401 才视为刷新令牌失效；网络、DNS、超时和 5xx
// 都保留本地 refresh token，等网络恢复后再次恢复会话。
export function classifyRefreshFailure(status: number | null | undefined): 'auth' | 'network' {
  return status === 401 ? 'auth' : 'network';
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
