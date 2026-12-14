export type RefreshOutcome = 'ok' | 'auth' | 'network';

// 只有网关明确返回 401 才视为刷新令牌失效；网络、DNS、超时和 5xx
// 都保留本地 refresh token，等网络恢复后再次恢复会话。
export function classifyRefreshFailure(status: number | null | undefined): 'auth' | 'network' {
  return status === 401 ? 'auth' : 'network';
}
