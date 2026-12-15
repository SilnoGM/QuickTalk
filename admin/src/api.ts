import { createRefreshCoordinator, resolveUnauthorizedAction } from './sessionPolicy';

const API = '/api/v1';
const SESSION_KEY = 'quicktalk_admin_session';
const DEVICE_KEY = 'quicktalk_admin_device';

export type AdminUser = {
  id: string;
  username: string;
  display_name: string;
  status: 'active' | 'disabled';
  must_change_password: boolean;
  created_at: string;
  root_path: string | null;
  relative_path: string | null;
  quota_bytes: number | null;
  used_bytes: number;
  device_count: number;
  last_seen_at: string | null;
};

export type SessionUser = {
  id: string;
  username: string;
  display_name: string;
  role: 'user' | 'admin';
  must_change_password: boolean;
};

export type Session = {
  accessToken: string;
  refreshToken: string;
  user: SessionUser;
};

export type Dashboard = {
  users: { total: number; active: number };
  devices: { active: number };
  capacity: { used: number; quota: number };
  alerts: number;
  alert_items: Array<{ type: string; user: string }>;
  recent_audit: Array<{
    id: string;
    actor_id: string | null;
    action: string;
    target_type: string;
    target_id: string | null;
    created_at: string;
  }>;
};

export type AuditLog = {
  id: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type Device = {
  id: string;
  name: string;
  platform: string;
  last_seen_at: string;
  created_at: string;
  revoked_at: string | null;
};

export type AdminPhrase = {
  id: string;
  title: string;
  content: string;
  image_count: number;
  tags: string[];
  use_count: number;
  updated_at: string;
};

export type SystemStatus = {
  version: string;
  node: string;
  uptime_seconds: number;
  disk: { total_bytes: number; free_bytes: number; used_bytes: number } | null;
  certificate: { valid_to: string } | { error: string } | null;
  backup: { time?: string; size?: number; result?: string } | null;
};

export type NasFolder = {
  name: string;
  path: string;
  mapped_user: string | null;
};

class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

function readSession(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
  } catch {
    return null;
  }
}

let session = readSession();

export function currentSession() {
  return session;
}

export function clearSession() {
  session = null;
  localStorage.removeItem(SESSION_KEY);
}

function saveSession(next: Session) {
  session = next;
  localStorage.setItem(SESSION_KEY, JSON.stringify(next));
}

function deviceId() {
  let value = localStorage.getItem(DEVICE_KEY);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, value);
  }
  return value;
}

async function rawRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const response = await fetch(`${API}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const error = body as { code?: string; message?: string } | null;
    throw new ApiError(error?.code ?? `HTTP_${response.status}`, error?.message ?? '请求失败', response.status);
  }
  return body as T;
}

async function performRefreshSession(): Promise<boolean> {
  const current = session;
  if (!current) return false;
  try {
    const refreshed = await rawRequest<{ access_token: string; refresh_token: string }>('/auth/refresh', {
      method: 'POST',
      body: { refresh_token: current.refreshToken }
    });
    if (session !== current) return session !== null;
    saveSession({ ...current, accessToken: refreshed.access_token, refreshToken: refreshed.refresh_token });
    return true;
  } catch {
    if (session === current) clearSession();
    return false;
  }
}

// 并发 401 共用一次刷新，避免用同一个 refresh token 并发轮换触发网关重放撤销。
const refreshCoordinator = createRefreshCoordinator(performRefreshSession);

function refreshSession(): Promise<boolean> {
  return refreshCoordinator.run();
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  if (!session) throw new ApiError('AUTH_REQUIRED', '请先登录', 401);
  const usedAccessToken = session.accessToken;
  try {
    return await rawRequest<T>(path, { ...options, token: usedAccessToken });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      const action = resolveUnauthorizedAction(session?.accessToken ?? null, usedAccessToken);
      if (action === 'retry') {
        const current = session;
        if (current) return rawRequest<T>(path, { ...options, token: current.accessToken });
      } else if (action === 'refresh' && (await refreshSession())) {
        const current = session;
        if (current) return rawRequest<T>(path, { ...options, token: current.accessToken });
      }
    }
    throw error;
  }
}

async function download(path: string, filename: string) {
  if (!session) throw new ApiError('AUTH_REQUIRED', '请先登录', 401);
  const response = await fetch(`${API}${path}`, {
    headers: { authorization: `Bearer ${session.accessToken}` }
  });
  if (!response.ok) {
    let message = '导出失败';
    try {
      const body = (await response.json()) as { message?: string };
      message = body.message ?? message;
    } catch {
      // ignore
    }
    throw new ApiError('EXPORT_FAILED', message, response.status);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export const api = {
  async login(username: string, password: string) {
    const result = await rawRequest<{
      access_token: string;
      refresh_token: string;
      must_change_password: boolean;
      user: SessionUser;
    }>('/auth/login', {
      method: 'POST',
      body: {
        username,
        password,
        device_id: deviceId(),
        device_name: '管理后台 Web',
        platform: 'web'
      }
    });
    if (result.user.role !== 'admin') {
      throw new ApiError('FORBIDDEN', '该账号不是管理员', 403);
    }
    saveSession({
      accessToken: result.access_token,
      refreshToken: result.refresh_token,
      user: result.user
    });
    return result;
  },

  async me() {
    return request<{ user: SessionUser }>('/auth/me');
  },

  async changePassword(currentPassword: string, newPassword: string) {
    await request<null>('/auth/change-password', {
      method: 'POST',
      body: { current_password: currentPassword, new_password: newPassword }
    });
    if (!(await refreshSession())) {
      throw new ApiError('AUTH_REQUIRED', '密码已修改，请重新登录', 401);
    }
    const me = await request<{ user: SessionUser }>('/auth/me');
    if (session) saveSession({ ...session, user: me.user });
    return me.user;
  },

  async logout() {
    const refreshToken = session?.refreshToken;
    clearSession();
    if (refreshToken) {
      await rawRequest<null>('/auth/logout', {
        method: 'POST',
        body: { refresh_token: refreshToken }
      }).catch(() => undefined);
    }
  },

  dashboard: () => request<Dashboard>('/admin/dashboard'),
  users: (query: { q?: string; status?: string }) => {
    const params = new URLSearchParams();
    if (query.q) params.set('q', query.q);
    if (query.status) params.set('status', query.status);
    const suffix = params.toString();
    return request<{ total: number; users: AdminUser[] }>(`/admin/users${suffix ? `?${suffix}` : ''}`);
  },
  createUser: (input: {
    username: string;
    display_name: string;
    root_path: string;
    quota_gb: number;
    status: 'active' | 'disabled';
  }) => request<AdminUser>('/admin/users', { method: 'POST', body: input }),
  updateUser: (id: string, input: { display_name?: string; status?: 'active' | 'disabled' }) =>
    request<AdminUser>(`/admin/users/${id}`, { method: 'PATCH', body: input }),
  resetPassword: (id: string) =>
    request<null>(`/admin/users/${id}/password-reset`, { method: 'POST' }),
  setQuota: (id: string, quotaGb: number) =>
    request<AdminUser>(`/admin/users/${id}/quota`, { method: 'PATCH', body: { quota_gb: quotaGb } }),
  getRoot: (id: string) =>
    request<{ path: string; relative_path: string; quota_bytes: number } | null>(`/admin/users/${id}/root`),
  setRoot: (id: string, pathValue: string) =>
    request<{ path: string; relative_path: string }>(`/admin/users/${id}/root`, {
      method: 'PATCH',
      body: { path: pathValue }
    }),
  devices: (id: string) => request<{ devices: Device[] }>(`/admin/users/${id}/devices`),
  revokeDevice: (userId: string, deviceIdValue: string) =>
    request<null>(`/admin/users/${userId}/devices/${deviceIdValue}`, { method: 'DELETE' }),
  phrases: (id: string) => request<{ phrases: AdminPhrase[] }>(`/admin/users/${id}/phrases`),
  bulkUsers: (action: 'disable' | 'enable' | 'reset_password' | 'unbind_devices' | 'quota', userIds: string[], quotaGb?: number) =>
    request<{ success: string[]; failed: Array<{ id: string; code: string; message: string }> }>(
      '/admin/users/bulk',
      { method: 'POST', body: { action, user_ids: userIds, ...(quotaGb ? { quota_gb: quotaGb } : {}) } }
    ),
  exportUsers: (query: { q?: string; status?: string } = {}) => {
    const params = new URLSearchParams();
    if (query.q) params.set('q', query.q);
    if (query.status) params.set('status', query.status);
    return download(`/admin/users/export${params.toString() ? `?${params.toString()}` : ''}`, 'quicktalk-users.csv');
  },
  exportAudit: (action?: string) =>
    download(`/admin/audit/export${action ? `?action=${encodeURIComponent(action)}` : ''}`, 'quicktalk-audit.csv'),
  audit: (query: { action?: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams();
    if (query.action) params.set('action', query.action);
    params.set('limit', String(query.limit ?? 50));
    params.set('offset', String(query.offset ?? 0));
    return request<{ total: number; logs: AuditLog[] }>(`/admin/audit?${params.toString()}`);
  },
  nasTree: (pathValue: string) =>
    request<{ path: string; folders: NasFolder[] }>(
      `/admin/nas/tree?path=${encodeURIComponent(pathValue)}`
    ),
  systemStatus: () => request<SystemStatus>('/admin/system/status'),
  settings: () =>
    request<{ audit_retention_days: number; update_channel: string }>('/admin/settings'),
  updateSettings: (input: { audit_retention_days?: number; update_channel?: string }) =>
    request<{ ok: true }>('/admin/settings', { method: 'PATCH', body: input }),
  admins: () =>
    request<{ admins: Array<{ id: string; username: string; display_name: string; status: string }> }>(
      '/admin/admins'
    )
};

export { ApiError };
