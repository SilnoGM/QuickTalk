import { openAsBlob } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, clipboard, ClipboardItem, dialog, ipcMain, safeStorage } from 'electron';
import { describePasteTarget, restoreAndPaste, setCaptureSuppressed } from './paste.js';
import { getPreferences } from './preferences.js';
import type {
  ApiError,
  ApiResult,
  AppPreferences,
  BrowseData,
  FileEntry,
  Phrase,
  PhraseFolder,
  PhraseInput,
  SessionView,
  UploadBatchItem,
  UploadBatchResult,
  UploadProgress,
  User,
  UserRoot
} from '../shared/types.js';

const productionGateway = 'https://quicktalk.qianshu.ltd:8443';
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

function resolveGatewayUrl(): string {
  const configured = process.env.QT_GATEWAY_URL?.trim();
  if (!configured) return productionGateway;

  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error('QT_GATEWAY_URL 不是合法 URL');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('QT_GATEWAY_URL 不能包含凭据、查询参数或锚点');
  }
  if (url.origin === productionGateway) return productionGateway;
  if (!app.isPackaged && url.protocol === 'http:' && loopbackHosts.has(url.hostname)) {
    return url.origin;
  }
  throw new Error('QT_GATEWAY_URL 只允许生产地址或开发机回环地址');
}

const gatewayUrl = resolveGatewayUrl();

type Session = {
  accessToken: string;
  refreshToken: string;
  user: User;
  root: UserRoot | null;
};

type LoginResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  must_change_password: boolean;
  user: User;
};

type RefreshResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  must_change_password: boolean;
};

type MeResponse = {
  user: User;
  root: UserRoot | null;
};

class GatewayError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

let session: Session | null = null;
let deviceId = '';
const thumbnailCache = new Map<string, string>();
const previewCache = new Map<string, string>();

function userDataPath(file: string) {
  return path.join(app.getPath('userData'), file);
}

async function loadDeviceId() {
  const file = userDataPath('device-id');
  try {
    const value = (await fs.readFile(file, 'utf8')).trim();
    if (value.length >= 8) return value;
  } catch {
    // 首次启动时生成
  }
  const value = randomUUID();
  await fs.writeFile(file, value, { encoding: 'utf8', mode: 0o600 });
  return value;
}

async function saveRefreshToken(token: string) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
  const encrypted = (await safeStorage.encryptStringAsync(token)).toString('base64');
  await fs.writeFile(userDataPath('refresh-token.bin'), encrypted, { encoding: 'utf8', mode: 0o600 });
}

async function readRefreshToken(): Promise<string | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
  try {
    const encrypted = Buffer.from(await fs.readFile(userDataPath('refresh-token.bin'), 'utf8'), 'base64');
    const decrypted = await safeStorage.decryptStringAsync(encrypted);
    if (decrypted.shouldReEncrypt) await saveRefreshToken(decrypted.result);
    return decrypted.result;
  } catch {
    return null;
  }
}

async function clearRefreshToken() {
  await fs.rm(userDataPath('refresh-token.bin'), { force: true });
}

async function request<T>(
  route: string,
  options: { method?: string; body?: unknown; token?: string } = {}
): Promise<T> {
  const url = new URL(route, gatewayUrl);
  if (url.origin !== gatewayUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }

  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new GatewayError('NETWORK_ERROR', '无法连接网关，请检查局域网或联系管理员', 0);
  }

  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!response.ok) {
    const error = body as Partial<ApiError> | null;
    throw new GatewayError(
      error?.code ?? `HTTP_${response.status}`,
      error?.message ?? '请求失败',
      response.status
    );
  }
  return body as T;
}

async function loadMe() {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const me = await request<MeResponse>('/api/v1/auth/me', { token: session.accessToken });
  session.user = me.user;
  session.root = me.root;
}

async function refreshSession(): Promise<boolean> {
  if (!session) return false;
  try {
    const refreshed = await request<RefreshResponse>('/api/v1/auth/refresh', {
      method: 'POST',
      body: { refresh_token: session.refreshToken }
    });
    session.accessToken = refreshed.access_token;
    session.refreshToken = refreshed.refresh_token;
    await saveRefreshToken(session.refreshToken);
    await loadMe();
    return true;
  } catch {
    session = null;
    await clearRefreshToken();
    return false;
  }
}

async function authorized<T>(
  route: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  try {
    return await request<T>(route, { ...options, token: session.accessToken });
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401 && (await refreshSession())) {
      return request<T>(route, { ...options, token: session.accessToken });
    }
    throw error;
  }
}

async function requestBinary(route: string, token: string) {
  const url = new URL(route, gatewayUrl);
  if (url.origin !== gatewayUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000)
    });
  } catch {
    throw new GatewayError('NETWORK_ERROR', '无法连接网关，请检查局域网或联系管理员', 0);
  }

  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = '读取缩略图失败';
    try {
      const body = (await response.json()) as Partial<ApiError>;
      code = body.code ?? code;
      message = body.message ?? message;
    } catch {
      // 非 JSON 错误响应
    }
    throw new GatewayError(code, message, response.status);
  }

  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get('content-type') ?? 'image/jpeg'
  };
}

async function authorizedBinary(route: string) {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  try {
    return await requestBinary(route, session.accessToken);
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401 && (await refreshSession())) {
      return requestBinary(route, session.accessToken);
    }
    throw error;
  }
}

async function uploadToGateway(
  filePath: string,
  directory: string,
  signal?: AbortSignal
): Promise<FileEntry> {
  const url = new URL(
    `/api/v1/files/upload?path=${encodeURIComponent(directory)}`,
    gatewayUrl
  );
  if (url.origin !== gatewayUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);

  let form: FormData;
  try {
    form = new FormData();
    form.append('file', await openAsBlob(filePath), path.basename(filePath));
  } catch {
    throw new GatewayError('UPLOAD_FAILED', '无法读取本地文件', 0);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5 * 60_000);
  const abort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abort, { once: true });
  }

  const cleanup = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  };
  const abortError = () =>
    signal?.aborted
      ? new GatewayError('UPLOAD_CANCELLED', '已取消上传', 0)
      : new GatewayError('UPLOAD_TIMEOUT', '上传超时，请重试', 0);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.accessToken}` },
      body: form,
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal
    });
  } catch {
    cleanup();
    if (controller.signal.aborted) throw abortError();
    throw new GatewayError('NETWORK_ERROR', '上传中断，请检查网络后重试', 0);
  }

  try {
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const error = body as Partial<ApiError> | null;
      throw new GatewayError(
        error?.code ?? `HTTP_${response.status}`,
        error?.message ?? '上传失败',
        response.status
      );
    }
    return body as FileEntry;
  } catch (error) {
    if (controller.signal.aborted) throw abortError();
    if (error instanceof GatewayError) throw error;
    throw new GatewayError('NETWORK_ERROR', '上传中断，请检查网络后重试', 0);
  } finally {
    cleanup();
  }
}

async function authorizedUpload(filePath: string, directory: string, signal?: AbortSignal) {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  try {
    return await uploadToGateway(filePath, directory, signal);
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401 && (await refreshSession())) {
      return uploadToGateway(filePath, directory, signal);
    }
    throw error;
  }
}

async function recordFileUse(fileId: string) {
  try {
    await authorized<FileEntry>(`/api/v1/files/${fileId}/use`, { method: 'POST' });
  } catch {
    // 使用统计失败不影响复制或粘贴。
  }
}

async function writeImageToClipboard(buffer: Buffer, contentType: string) {
  const type = contentType || 'image/jpeg';
  const bytes = new Uint8Array(buffer.length);
  bytes.set(buffer);
  const blob = new Blob([bytes], { type });
  await clipboard.write([new ClipboardItem({ [type]: blob })]);
}

function preferenceView(): AppPreferences {
  return {
    ...getPreferences(),
    launchAtLogin: app.getLoginItemSettings().openAtLogin,
    version: app.getVersion()
  };
}

function view(): SessionView {
  return {
    authenticated: Boolean(session),
    user: session?.user ?? null,
    root: session?.root ?? null,
    mustChangePassword: session?.user.must_change_password ?? false,
    gatewayUrl
  };
}

function ok<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}

function fail(error: unknown): ApiResult<never> {
  if (error instanceof GatewayError) {
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  return { ok: false, error: { code: 'INTERNAL', message: '客户端内部错误' } };
}

const uploadExtensions = new Set([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'heic',
  'heif',
  'mp4',
  'mov',
  'm4v',
  'webm',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'txt',
  'csv',
  'md'
]);

type UploadBatchRecord = {
  directory: string;
  controller: AbortController;
  failed: string[];
};

const uploadBatches = new Map<string, UploadBatchRecord>();

function uploadDialogFilters() {
  return [{ name: '素材', extensions: [...uploadExtensions] }];
}

function sendProgress(send: (progress: UploadProgress) => void, progress: UploadProgress) {
  try {
    send(progress);
  } catch {
    // 窗口已关闭时忽略进度事件。
  }
}

async function runUploadBatch(
  send: (progress: UploadProgress) => void,
  directory: string,
  filePaths: string[]
): Promise<UploadBatchResult> {
  const batchId = randomUUID();
  const controller = new AbortController();
  const record: UploadBatchRecord = { directory, controller, failed: [] };
  uploadBatches.set(batchId, record);
  while (uploadBatches.size > 20) {
    const oldest = uploadBatches.keys().next().value;
    if (!oldest) break;
    uploadBatches.delete(oldest);
  }

  const names = filePaths.map((filePath) => path.basename(filePath));
  sendProgress(send, { batchId, phase: 'start', total: filePaths.length, items: names });
  const results: UploadBatchItem[] = [];

  for (let index = 0; index < filePaths.length; index += 1) {
    const filePath = filePaths[index]!;
    const name = names[index]!;

    if (controller.signal.aborted) {
      results.push({ name, ok: false, error: '已取消' });
      sendProgress(send, {
        batchId,
        phase: 'item',
        total: filePaths.length,
        index,
        name,
        status: 'error',
        error: '已取消'
      });
      continue;
    }

    sendProgress(send, {
      batchId,
      phase: 'item',
      total: filePaths.length,
      index,
      name,
      status: 'uploading'
    });

    try {
      if (!path.isAbsolute(filePath)) {
        throw new GatewayError('INVALID_FILE', '文件路径不合法', 400);
      }
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) {
        throw new GatewayError('UNSUPPORTED_FILE', '不支持上传文件夹', 415);
      }
      if (!uploadExtensions.has(path.extname(filePath).slice(1).toLowerCase())) {
        throw new GatewayError('UNSUPPORTED_TYPE', '不支持的文件类型', 415);
      }
      const file = await authorizedUpload(filePath, directory, controller.signal);
      results.push({ name, ok: true, file });
      sendProgress(send, {
        batchId,
        phase: 'item',
        total: filePaths.length,
        index,
        name,
        status: 'done'
      });
    } catch (error) {
      const cancelled =
        controller.signal.aborted ||
        (error instanceof GatewayError && error.code === 'UPLOAD_CANCELLED');
      const message = cancelled
        ? '已取消'
        : error instanceof GatewayError
          ? error.message
          : '上传失败';
      const retryable =
        !cancelled &&
        (!(error instanceof GatewayError) || error.status === 0 || error.status >= 500);
      results.push({ name, ok: false, error: message, retryable });
      if (retryable) record.failed.push(filePath);
      sendProgress(send, {
        batchId,
        phase: 'item',
        total: filePaths.length,
        index,
        name,
        status: 'error',
        error: message,
        retryable
      });
    }
  }

  const done = results.filter((item) => item.ok).length;
  sendProgress(send, {
    batchId,
    phase: 'end',
    total: results.length,
    done,
    failed: results.length - done,
    cancelled: controller.signal.aborted
  });
  return { cancelled: controller.signal.aborted, batchId, results };
}

function progressSender(event: Electron.IpcMainInvokeEvent) {
  return (progress: UploadProgress) => event.sender.send('files:upload-progress', progress);
}

export async function restoreSession() {
  deviceId = await loadDeviceId();
  const refreshToken = await readRefreshToken();
  if (!refreshToken) return;

  const placeholderUser: User = {
    id: '',
    username: '',
    display_name: '',
    role: 'user',
    must_change_password: false
  };
  session = { accessToken: '', refreshToken, user: placeholderUser, root: null };
  if (!(await refreshSession())) {
    session = null;
  }
}

export function registerIpcHandlers() {
  ipcMain.handle('session:get', async () => ok(view()));

  ipcMain.handle('auth:login', async (_event, input: { username: string; password: string }) => {
    try {
      const result = await request<LoginResponse>('/api/v1/auth/login', {
        method: 'POST',
        body: {
          username: input.username.trim(),
          password: input.password,
          device_id: deviceId,
          device_name: os.hostname() || 'QuickTalk 设备',
          platform: process.platform === 'darwin' ? 'macos' : 'windows'
        }
      });
      thumbnailCache.clear();
      previewCache.clear();
      session = {
        accessToken: result.access_token,
        refreshToken: result.refresh_token,
        user: result.user,
        root: null
      };
      await saveRefreshToken(result.refresh_token);
      await loadMe();
      return ok(view());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    'auth:change-password',
    async (_event, input: { currentPassword: string; newPassword: string }) => {
      try {
        await authorized<null>('/api/v1/auth/change-password', {
          method: 'POST',
          body: {
            current_password: input.currentPassword,
            new_password: input.newPassword
          }
        });
        // 改密会提升 tokenVersion，旧 access token 立即失效；用当前设备的
        // refresh token 换一对新令牌，保持本机登录。
        if (!(await refreshSession())) {
          throw new GatewayError('AUTH_REQUIRED', '密码已修改，请使用新密码重新登录', 401);
        }
        return ok(view());
      } catch (error) {
        return fail(error);
      }
    }
  );

  ipcMain.handle('auth:logout', async () => {
    const refreshToken = session?.refreshToken;
    try {
      if (refreshToken) {
        await request<null>('/api/v1/auth/logout', {
          method: 'POST',
          body: { refresh_token: refreshToken }
        });
      }
    } catch {
      // 本地退出优先，不因网关不可达阻塞
    }
    session = null;
    thumbnailCache.clear();
    previewCache.clear();
    await clearRefreshToken();
    return ok(view());
  });

  ipcMain.handle('files:list', async (_event, relativePath: string, query?: string) => {
    try {
      const params = new URLSearchParams({ path: relativePath });
      if (typeof query === 'string' && query.trim()) params.set('q', query.trim());
      const data = await authorized<BrowseData>(`/api/v1/files?${params.toString()}`);
      return ok(data);
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:thumb', async (_event, fileId: string, version: string) => {
    try {
      if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) {
        throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
      }
      const cacheKey = `${fileId}:${typeof version === 'string' ? version : ''}`;
      const cached = thumbnailCache.get(cacheKey);
      if (cached) return ok(cached);

      const image = await authorizedBinary(`/api/v1/files/${fileId}/thumb`);
      const dataUrl = `data:${image.contentType};base64,${image.buffer.toString('base64')}`;
      if (thumbnailCache.size >= 200) {
        const oldest = thumbnailCache.keys().next().value;
        if (oldest) thumbnailCache.delete(oldest);
      }
      thumbnailCache.set(cacheKey, dataUrl);
      return ok(dataUrl);
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:preview', async (_event, fileId: string, version: string) => {
    try {
      if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) {
        throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
      }
      const cacheKey = `${fileId}:${typeof version === 'string' ? version : ''}`;
      const cached = previewCache.get(cacheKey);
      if (cached) return ok(cached);

      const image = await authorizedBinary(`/api/v1/files/${fileId}/preview`);
      const dataUrl = `data:${image.contentType};base64,${image.buffer.toString('base64')}`;
      if (previewCache.size >= 10) {
        const oldest = previewCache.keys().next().value;
        if (oldest) previewCache.delete(oldest);
      }
      previewCache.set(cacheKey, dataUrl);
      return ok(dataUrl);
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:copy-image', async (_event, fileId: string) => {
    try {
      if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) {
        throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
      }
      const image = await authorizedBinary(`/api/v1/files/${fileId}/content`);
      await writeImageToClipboard(image.buffer, image.contentType);
      await recordFileUse(fileId);
      return ok({ copied: true as const });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('prefs:get', async () => ok(preferenceView()));

  ipcMain.handle('prefs:launch-at-login', async (_event, enabled: boolean) => {
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
      return ok(preferenceView());
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('paste:target', async () => ok(describePasteTarget()));

  ipcMain.handle('files:take-image', async (_event, fileId: string) => {
    try {
      if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) {
        throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
      }
      const image = await authorizedBinary(`/api/v1/files/${fileId}/content`);
      await writeImageToClipboard(image.buffer, image.contentType);
      if (!getPreferences().autoPaste) {
        await recordFileUse(fileId);
        return ok({ copied: true as const, pasted: false, message: '自动粘贴已关闭' });
      }
      const pasted = await restoreAndPaste();
      await recordFileUse(fileId);
      return ok({
        copied: true as const,
        pasted: pasted.ok,
        message: pasted.ok ? undefined : pasted.error
      });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    'phrases:list',
    async (
      _event,
      input: { q?: string; folderId?: string; favorite?: boolean } | undefined
    ) => {
      try {
        const params = new URLSearchParams();
        if (input?.q) params.set('q', input.q);
        if (input?.folderId) params.set('folder_id', input.folderId);
        if (input?.favorite) params.set('favorite', '1');
        const suffix = params.toString();
        return ok(await authorized<{ total: number; phrases: Phrase[] }>(`/api/v1/phrases${suffix ? `?${suffix}` : ''}`));
      } catch (error) {
        return fail(error);
      }
    }
  );

  ipcMain.handle('phrases:folders', async () => {
    try {
      return ok(await authorized<{ folders: PhraseFolder[] }>('/api/v1/phrase-folders'));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    'phrases:create-folder',
    async (_event, name: string, parentId?: string | null) => {
      try {
        if (typeof name !== 'string' || !name.trim() || name.length > 40) {
          throw new GatewayError('INVALID_NAME', '文件夹名称不合法', 400);
        }
        if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') {
          throw new GatewayError('INVALID_PARENT', '上级文件夹不合法', 400);
        }
        return ok(
          await authorized<PhraseFolder>('/api/v1/phrase-folders', {
            method: 'POST',
            body: { name: name.trim(), parent_id: parentId ?? null }
          })
        );
      } catch (error) {
        return fail(error);
      }
    }
  );

  ipcMain.handle('phrases:create', async (_event, input: PhraseInput) => {
    try {
      return ok(await authorized<Phrase>('/api/v1/phrases', { method: 'POST', body: input }));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('phrases:update', async (_event, id: string, input: Partial<PhraseInput>) => {
    try {
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
        throw new GatewayError('INVALID_PHRASE_ID', '话术标识不合法', 400);
      }
      return ok(await authorized<Phrase>(`/api/v1/phrases/${id}`, { method: 'PATCH', body: input }));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('phrases:delete', async (_event, id: string) => {
    try {
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
        throw new GatewayError('INVALID_PHRASE_ID', '话术标识不合法', 400);
      }
      await authorized<null>(`/api/v1/phrases/${id}`, { method: 'DELETE' });
      return ok({ deleted: true as const });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('phrases:use', async (_event, id: string) => {
    try {
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
        throw new GatewayError('INVALID_PHRASE_ID', '话术标识不合法', 400);
      }
      return ok(await authorized<{ use_count: number }>(`/api/v1/phrases/${id}/use`, { method: 'POST' }));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('clipboard:copy-text', async (_event, text: string) => {
    try {
      if (typeof text !== 'string' || !text || text.length > 5000) {
        throw new GatewayError('INVALID_TEXT', '文本不合法', 400);
      }
      await clipboard.writeText(text);
      return ok({ copied: true as const });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('clipboard:take-text', async (_event, text: string) => {
    try {
      if (typeof text !== 'string' || !text || text.length > 5000) {
        throw new GatewayError('INVALID_TEXT', '文本不合法', 400);
      }
      await clipboard.writeText(text);
      if (!getPreferences().autoPaste) {
        return ok({ copied: true as const, pasted: false, message: '自动粘贴已关闭' });
      }
      const pasted = await restoreAndPaste();
      return ok({ copied: true as const, pasted: pasted.ok, message: pasted.ok ? undefined : pasted.error });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    'files:update',
    async (_event, fileId: string, input: { name?: string; path?: string }) => {
      try {
        if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) {
          throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
        }
        const body: { name?: string; path?: string } = {};
        if (typeof input?.name === 'string' && input.name.trim()) body.name = input.name.trim();
        if (typeof input?.path === 'string') body.path = input.path;
        if (body.name === undefined && body.path === undefined) {
          throw new GatewayError('INVALID_INPUT', '没有需要修改的内容', 400);
        }
        return ok(
          await authorized<FileEntry>(`/api/v1/files/${fileId}`, { method: 'PATCH', body })
        );
      } catch (error) {
        return fail(error);
      }
    }
  );

  ipcMain.handle('files:folders', async (_event, relativePath: string) => {
    try {
      const params = new URLSearchParams({ path: relativePath });
      return ok(
        await authorized<{ path: string; folders: BrowseData['folders'] }>(
          `/api/v1/folders?${params.toString()}`
        )
      );
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('folders:create', async (_event, directory: string, name: string) => {
    try {
      if (typeof name !== 'string' || !name.trim()) {
        throw new GatewayError('INVALID_NAME', '文件夹名称不合法', 400);
      }
      return ok(
        await authorized<{ name: string; path: string }>('/api/v1/folders', {
          method: 'POST',
          body: { path: directory, name: name.trim() }
        })
      );
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('folders:rename', async (_event, directory: string, name: string) => {
    try {
      if (typeof directory !== 'string' || !directory || typeof name !== 'string' || !name.trim()) {
        throw new GatewayError('INVALID_NAME', '文件夹名称不合法', 400);
      }
      return ok(
        await authorized<{ name: string; path: string }>('/api/v1/folders', {
          method: 'PATCH',
          body: { path: directory, name: name.trim() }
        })
      );
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('folders:delete', async (_event, directory: string) => {
    try {
      if (typeof directory !== 'string' || !directory) {
        throw new GatewayError('INVALID_PATH', '文件夹路径不合法', 400);
      }
      const params = new URLSearchParams({ path: directory });
      await authorized<null>(`/api/v1/folders?${params.toString()}`, { method: 'DELETE' });
      return ok({ deleted: true as const });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:upload', async (_event, directory: string) => {
    try {
      if (typeof directory !== 'string' || directory.length > 1024) {
        throw new GatewayError('INVALID_PATH', '目标目录不合法', 400);
      }
      setCaptureSuppressed(true);
      let picked;
      try {
        picked = await dialog.showOpenDialog({
        properties: ['openFile'],
        filters: [
          {
            name: '素材',
            extensions: [
              'jpg',
              'jpeg',
              'png',
              'gif',
              'webp',
              'heic',
              'heif',
              'mp4',
              'mov',
              'm4v',
              'webm',
              'pdf',
              'doc',
              'docx',
              'xls',
              'xlsx',
              'ppt',
              'pptx',
              'txt',
              'csv',
              'md'
            ]
          }
        ]
        });
      } finally {
        setCaptureSuppressed(false);
      }
      if (picked.canceled || !picked.filePaths[0]) {
        return ok({ cancelled: true });
      }
      const uploaded = await authorizedUpload(picked.filePaths[0], directory);
      return ok({ cancelled: false, uploaded });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:upload-batch', async (event, directory: string) => {
    try {
      if (typeof directory !== 'string' || directory.length > 1024) {
        throw new GatewayError('INVALID_PATH', '目标目录不合法', 400);
      }
      setCaptureSuppressed(true);
      let picked;
      try {
        picked = await dialog.showOpenDialog({
          properties: ['openFile', 'multiSelections'],
          filters: uploadDialogFilters()
        });
      } finally {
        setCaptureSuppressed(false);
      }
      if (picked.canceled || picked.filePaths.length === 0) {
        return ok({ cancelled: true });
      }
      return ok(await runUploadBatch(progressSender(event), directory, picked.filePaths));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle(
    'files:upload-dropped',
    async (event, directory: string, filePaths: string[]) => {
      try {
        if (typeof directory !== 'string' || directory.length > 1024) {
          throw new GatewayError('INVALID_PATH', '目标目录不合法', 400);
        }
        if (
          !Array.isArray(filePaths) ||
          filePaths.length === 0 ||
          filePaths.length > 50 ||
          filePaths.some((filePath) => typeof filePath !== 'string' || filePath.length > 4096)
        ) {
          throw new GatewayError('INVALID_FILE', '拖入的文件不合法', 400);
        }
        return ok(await runUploadBatch(progressSender(event), directory, filePaths));
      } catch (error) {
        return fail(error);
      }
    }
  );

  ipcMain.handle('files:upload-cancel', async (_event, batchId: string) => {
    if (typeof batchId !== 'string' || !batchId) {
      return fail(new GatewayError('INVALID_BATCH', '上传批次不合法', 400));
    }
    const record = uploadBatches.get(batchId);
    record?.controller.abort();
    return ok({ cancelled: Boolean(record) });
  });

  ipcMain.handle('files:upload-retry', async (event, batchId: string) => {
    try {
      if (typeof batchId !== 'string' || !batchId) {
        throw new GatewayError('INVALID_BATCH', '上传批次不合法', 400);
      }
      const record = uploadBatches.get(batchId);
      if (!record) {
        throw new GatewayError('UPLOAD_BATCH_NOT_FOUND', '上传记录已过期', 404);
      }
      const retryPaths = record.failed.slice();
      if (retryPaths.length === 0) {
        return ok({ cancelled: false, batchId, results: [] });
      }
      return ok(await runUploadBatch(progressSender(event), record.directory, retryPaths));
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:delete', async (_event, fileId: string) => {
    try {
      if (typeof fileId !== 'string' || !/^[0-9a-f-]{36}$/i.test(fileId)) {
        throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
      }
      await authorized<null>(`/api/v1/files/${fileId}`, { method: 'DELETE' });
      for (const key of thumbnailCache.keys()) {
        if (key.startsWith(`${fileId}:`)) thumbnailCache.delete(key);
      }
      return ok({ deleted: true as const });
    } catch (error) {
      return fail(error);
    }
  });
}
