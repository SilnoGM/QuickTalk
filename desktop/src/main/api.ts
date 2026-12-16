import { createReadStream, promises as fs } from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  app,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  nativeImage,
  protocol,
  safeStorage
} from 'electron';
import { describePasteTarget, getPasteTarget, isTargetForeground, pasteWithoutActivation, restoreAndPaste, setCaptureSuppressed } from './paste.js';
import {
  ensureDragFile,
  isDragCachePath,
  MAX_DRAG_BYTES,
  pinDragFile,
  startDragCache,
  stopDragCache
} from './dragCache.js';
import { getPreferences } from './preferences.js';
import { getGatewayUrl } from './gatewayConfig.js';
import { classifyRefreshFailure, resolveUnauthorizedAction, type RefreshOutcome } from './sessionPolicy.js';
import { createRefreshCoordinator } from './refreshCoordinator.js';
import type {
  ApiError,
  ApiResult,
  AppPreferences,
  BrowseData,
  FileEntry,
  FileUsage,
  Phrase,
  PhraseBlockInput,
  PhraseFolder,
  PhraseInput,
  PhraseTakeResult,
  PhraseUploadProgress,
  SessionView,
  UploadBatchItem,
  UploadBatchResult,
  UploadProgress,
  User,
  UserRoot
} from '../shared/types.js';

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

function requireGatewayUrl(): string {
  const url = getGatewayUrl();
  if (!url) throw new GatewayError('SETUP_REQUIRED', '尚未完成初始化', 0);
  return url;
}

function networkError() {
  return new GatewayError('NETWORK_ERROR', '无法连接网关，请检查局域网或联系管理员', 0);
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

// 设备标识与网关配置无关：首次安装走初始化向导时也要先生成，
// 否则向导结束后同一次进程内登录会提交空 device_id 被网关拒绝。
export async function ensureDeviceId() {
  if (!deviceId) deviceId = await loadDeviceId();
  return deviceId;
}

async function saveRefreshToken(token: string) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
  const encrypted = (await safeStorage.encryptStringAsync(token)).toString('base64');
  const target = userDataPath('refresh-token.bin');
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, encrypted, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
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
  const baseUrl = requireGatewayUrl();
  const url = new URL(route, baseUrl);
  if (url.origin !== baseUrl) {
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
  const current = session;
  if (!current) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const me = await request<MeResponse>('/api/v1/auth/me', { token: current.accessToken });
  if (session !== current) return;
  current.user = me.user;
  current.root = me.root;
}

async function performRefreshSession(): Promise<RefreshOutcome> {
  const current = session;
  if (!current) return 'auth';
  try {
    const refreshed = await request<RefreshResponse>('/api/v1/auth/refresh', {
      method: 'POST',
      body: { refresh_token: current.refreshToken }
    });
    // 刷新期间用户已退出、切换网关或重新登录时，丢弃这次结果。
    if (session !== current) return 'auth';
    current.accessToken = refreshed.access_token;
    current.refreshToken = refreshed.refresh_token;
    await saveRefreshToken(current.refreshToken);
    if (session !== current) {
      if (session === null) await clearRefreshToken().catch(() => undefined);
      return 'auth';
    }
    await loadMe();
    if (session !== current) return 'auth';
    return 'ok';
  } catch (error) {
    const status = error instanceof GatewayError ? error.status : null;
    const outcome = classifyRefreshFailure(status);
    // 网络/DNS/超时等临时失败保留本地 refresh token，避免重启时网络未就绪把登录态清掉。
    if (outcome === 'auth' && session === current) {
      session = null;
      await clearRefreshToken();
    }
    return outcome;
  }
}

// 并发 401 共用一次刷新，避免用同一个 refresh token 并发轮换触发网关重放撤销。
const refreshCoordinator = createRefreshCoordinator(performRefreshSession);

function refreshSession(): Promise<RefreshOutcome> {
  return refreshCoordinator.run();
}

async function recoverFromUnauthorized(usedAccessToken: string): Promise<boolean> {
  const action = resolveUnauthorizedAction(session?.accessToken ?? null, usedAccessToken);
  if (action === 'auth') return false;
  if (action === 'retry') return true;
  const outcome = await refreshSession();
  if (outcome === 'network') throw networkError();
  return outcome === 'ok' && session !== null;
}

async function authorized<T>(
  route: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const usedAccessToken = session.accessToken;
  try {
    return await request<T>(route, { ...options, token: usedAccessToken });
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401) {
      if (await recoverFromUnauthorized(usedAccessToken)) {
        const current = session;
        if (current) return request<T>(route, { ...options, token: current.accessToken });
      }
    }
    throw error;
  }
}

async function requestBinary(route: string, token: string, timeoutMs = 15_000) {
  const baseUrl = requireGatewayUrl();
  const url = new URL(route, baseUrl);
  if (url.origin !== baseUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs)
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

async function authorizedBinary(route: string, timeoutMs = 15_000) {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const usedAccessToken = session.accessToken;
  try {
    return await requestBinary(route, usedAccessToken, timeoutMs);
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401) {
      if (await recoverFromUnauthorized(usedAccessToken)) {
        const current = session;
        if (current) return requestBinary(route, current.accessToken, timeoutMs);
      }
    }
    throw error;
  }
}

const DRAG_DOWNLOAD_IDLE_MS = 30_000;

// 拖拽缓存要保存原文件，不能走 requestBinary 的 arrayBuffer，否则大视频会整份进内存。
async function requestToFile(route: string, token: string, targetPath: string) {
  const baseUrl = requireGatewayUrl();
  const url = new URL(route, baseUrl);
  if (url.origin !== baseUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }

  const controller = new AbortController();
  let idleTimer: NodeJS.Timeout | null = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), DRAG_DOWNLOAD_IDLE_MS);
  };
  resetIdle();

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        credentials: 'omit',
        signal: controller.signal
      });
    } catch {
      throw new GatewayError('NETWORK_ERROR', '无法连接网关，请检查局域网或联系管理员', 0);
    }

    if (!response.ok) {
      let code = `HTTP_${response.status}`;
      let message = '下载文件失败';
      try {
        const body = (await response.json()) as Partial<ApiError>;
        code = body.code ?? code;
        message = body.message ?? message;
      } catch {
        // 非 JSON 错误响应
      }
      throw new GatewayError(code, message, response.status);
    }

    const body = response.body;
    if (!body) throw new GatewayError('EMPTY_RESPONSE', '文件内容为空', 0);
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > MAX_DRAG_BYTES) {
      throw new GatewayError('FILE_TOO_LARGE', '文件过大，暂不支持拖拽', 413);
    }

    const handle = await fs.open(targetPath, 'wx');
    let received = 0;
    try {
      for await (const chunk of Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        received += buffer.length;
        if (received > MAX_DRAG_BYTES) {
          throw new GatewayError('FILE_TOO_LARGE', '文件过大，暂不支持拖拽', 413);
        }
        await handle.write(buffer);
        resetIdle();
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
        throw new GatewayError('DISK_FULL', '磁盘空间不足，无法准备拖拽文件', 0);
      }
      throw new GatewayError('DOWNLOAD_INTERRUPTED', '下载中断，请重试', 0);
    } finally {
      await handle.close();
    }

    if (declared > 0 && received !== declared) {
      throw new GatewayError('INCOMPLETE_DOWNLOAD', '下载不完整，请重试', 0);
    }
    return received;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
  }
}

async function authorizedDownloadTo(route: string, targetPath: string) {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const usedAccessToken = session.accessToken;
  try {
    return await requestToFile(route, usedAccessToken, targetPath);
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401) {
      if (await recoverFromUnauthorized(usedAccessToken)) {
        const current = session;
        if (current) return requestToFile(route, current.accessToken, targetPath);
      }
    }
    throw error;
  }
}

function writeChunk(
  request: ClientRequest,
  chunk: Buffer,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      request.off('drain', onDrain);
      request.off('error', onError);
      request.off('close', onClose);
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onDrain = () => finish();
    const onError = (error: Error) => finish(error);
    // request.destroy() 之后 'error' 可能先于这里注册就发完了，只等 drain 会永远挂住；
    // 'close' 一定会在销毁后触发，用它兜底结束等待。
    const onClose = () => finish(new Error('UPLOAD_ABORTED'));
    request.once('error', onError);
    request.once('close', onClose);
    if (signal?.aborted || request.destroyed) {
      finish(new Error('UPLOAD_ABORTED'));
      return;
    }
    try {
      if (request.write(chunk)) finish();
      else request.once('drain', onDrain);
    } catch (error) {
      finish(error instanceof Error ? error : new Error('UPLOAD_ABORTED'));
    }
  });
}

async function uploadToGateway(
  filePath: string,
  endpoint: string,
  accessToken: string,
  signal?: AbortSignal,
  onProgress?: (sentBytes: number, totalBytes: number) => void
): Promise<FileEntry> {
  const baseUrl = requireGatewayUrl();
  const url = new URL(endpoint, baseUrl);
  if (url.origin !== baseUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }

  let size = 0;
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    size = stat.size;
  } catch {
    throw new GatewayError('UPLOAD_FAILED', '无法读取本地文件', 0);
  }

  const boundary = `----QuickTalk${randomUUID().replace(/-/g, '')}`;
  const filename = path.basename(filePath).replace(/["\\\r\n]/g, '_');
  const prefix = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\n',
    'utf8'
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
  let request: ClientRequest;
  try {
    request = transport(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': prefix.length + size + suffix.length,
        accept: 'application/json'
      }
    });
  } catch {
    throw new GatewayError('NETWORK_ERROR', '上传中断，请检查网络后重试', 0);
  }

  let aborted = false;
  let timedOut = false;
  let readStream: ReturnType<typeof createReadStream> | null = null;
  const timer = setTimeout(() => {
    timedOut = true;
    request.destroy(new Error('UPLOAD_TIMEOUT'));
  }, 5 * 60_000);
  const abort = () => {
    aborted = true;
    // 先停掉本地读流，避免取消后继续把大文件读完。
    readStream?.destroy();
    request.destroy(new Error('UPLOAD_ABORTED'));
  };
  if (signal) {
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  }

  const responsePromise = new Promise<{ status: number; text: string }>((resolve, reject) => {
    request.once('response', (response) => {
      const chunks: Buffer[] = [];
      let length = 0;
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (length < 1_000_000) {
          chunks.push(buffer);
          length += buffer.length;
        }
      });
      response.once('end', () => {
        resolve({
          status: response.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8')
        });
      });
      response.once('error', reject);
    });
    request.once('error', reject);
  });
  void responsePromise.catch(() => undefined);

  try {
    await writeChunk(request, prefix, signal);
    readStream = createReadStream(filePath);
    let sent = 0;
    for await (const chunk of readStream) {
      if (aborted || signal?.aborted) {
        throw new GatewayError('UPLOAD_CANCELLED', '已取消上传', 0);
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      await writeChunk(request, buffer, signal);
      sent += buffer.length;
      try {
        onProgress?.(sent, size);
      } catch {
        // 进度回调异常不能中断上传。
      }
    }
    await writeChunk(request, suffix, signal);
    request.end();

    const response = await responsePromise;
    let body: unknown = null;
    try {
      body = response.text ? JSON.parse(response.text) : null;
    } catch {
      body = null;
    }
    if (response.status < 200 || response.status >= 300) {
      const error = body as Partial<ApiError> | null;
      throw new GatewayError(
        error?.code ?? `HTTP_${response.status}`,
        error?.message ?? '上传失败',
        response.status
      );
    }
    return body as FileEntry;
  } catch (error) {
    readStream?.destroy();
    request.destroy();
    if (aborted || signal?.aborted) {
      throw new GatewayError('UPLOAD_CANCELLED', '已取消上传', 0);
    }
    if (timedOut) {
      throw new GatewayError('UPLOAD_TIMEOUT', '上传超时，请重试', 0);
    }
    if (error instanceof GatewayError) throw error;
    throw new GatewayError('NETWORK_ERROR', '上传中断，请检查网络后重试', 0);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function authorizedUploadRequest(
  filePath: string,
  endpoint: string,
  signal?: AbortSignal,
  onProgress?: (sentBytes: number, totalBytes: number) => void
) {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const usedAccessToken = session.accessToken;
  try {
    return await uploadToGateway(filePath, endpoint, usedAccessToken, signal, onProgress);
  } catch (error) {
    if (error instanceof GatewayError && error.status === 401) {
      if (await recoverFromUnauthorized(usedAccessToken)) {
        const current = session;
        if (current) return uploadToGateway(filePath, endpoint, current.accessToken, signal, onProgress);
      }
    }
    throw error;
  }
}

async function authorizedUpload(
  filePath: string,
  directory: string,
  signal?: AbortSignal,
  onProgress?: (sentBytes: number, totalBytes: number) => void
) {
  return authorizedUploadRequest(
    filePath,
    `/api/v1/files/upload?path=${encodeURIComponent(directory)}`,
    signal,
    onProgress
  );
}

async function authorizedPhraseImageUpload(
  filePath: string,
  hint: string,
  onProgress?: (sentBytes: number, totalBytes: number) => void
) {
  return authorizedUploadRequest(
    filePath,
    `/api/v1/phrases/images?hint=${encodeURIComponent(hint)}`,
    undefined,
    onProgress
  );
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

const MAX_PHRASE_TAKE_BLOCKS = 20;
const MAX_PHRASE_TAKE_IMAGES = 9;
const MAX_PHRASE_TEXT_LENGTH = 5000;
// 与试验壳验证过的节奏一致：文字后 400ms，图片后 1000ms。
const PHRASE_TEXT_SETTLE_MS = 400;
const PHRASE_IMAGE_SETTLE_MS = 1000;
let phraseTakeInFlight = false;

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function validatePhraseTakeBlocks(input: unknown): PhraseBlockInput[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_PHRASE_TAKE_BLOCKS) {
    throw new GatewayError('INVALID_BLOCKS', '话术内容不合法', 400);
  }
  let textLength = 0;
  let imageCount = 0;
  const blocks: PhraseBlockInput[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') {
      throw new GatewayError('INVALID_BLOCKS', '话术内容不合法', 400);
    }
    const block = raw as { type?: unknown; text?: unknown; file_id?: unknown };
    if (block.type === 'text') {
      if (typeof block.text !== 'string' || !block.text) {
        throw new GatewayError('INVALID_BLOCKS', '文字内容不合法', 400);
      }
      textLength += block.text.length;
      if (textLength > MAX_PHRASE_TEXT_LENGTH) {
        throw new GatewayError('TEXT_TOO_LONG', `话术文字最多 ${MAX_PHRASE_TEXT_LENGTH} 字`, 400);
      }
      blocks.push({ type: 'text', text: block.text });
      continue;
    }
    if (block.type === 'image') {
      if (typeof block.file_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(block.file_id)) {
        throw new GatewayError('INVALID_FILE_ID', '图片标识不合法', 400);
      }
      imageCount += 1;
      if (imageCount > MAX_PHRASE_TAKE_IMAGES) {
        throw new GatewayError('TOO_MANY_IMAGES', `每条话术最多 ${MAX_PHRASE_TAKE_IMAGES} 张图片`, 400);
      }
      blocks.push({ type: 'image', file_id: block.file_id });
      continue;
    }
    throw new GatewayError('INVALID_BLOCKS', '话术内容不合法', 400);
  }
  return blocks;
}

async function copyPhraseFallback(blocks: PhraseBlockInput[]) {
  const text = blocks
    .filter((block): block is Extract<PhraseBlockInput, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  if (text) {
    await clipboard.writeText(text);
    return { copied: true, message: '已复制文字部分；图片需要逐张取用' };
  }
  const firstImage = blocks.find(
    (block): block is Extract<PhraseBlockInput, { type: 'image' }> => block.type === 'image'
  );
  if (!firstImage) return { copied: false, message: '没有可复制的内容' };
  const image = await authorizedBinary(`/api/v1/files/${firstImage.file_id}/content`);
  await writeImageToClipboard(image.buffer, image.contentType);
  void recordFileUse(firstImage.file_id);
  return { copied: true, message: '已复制第一张图片；其余内容需要逐段取用' };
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
    gatewayUrl: getGatewayUrl() ?? ''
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
  // 取消时不依赖底层 HTTP 清理一定及时返回：一旦 abort，批次立即按“已取消”收尾。
  const cancelledPromise = new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(new GatewayError('UPLOAD_CANCELLED', '已取消上传', 0));
    if (controller.signal.aborted) onAbort();
    else controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  cancelledPromise.catch(() => undefined);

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
      let lastProgressAt = 0;
      const uploadPromise = authorizedUpload(
        filePath,
        directory,
        controller.signal,
        (sentBytes, totalBytes) => {
          const percent = totalBytes > 0 ? Math.min(100, Math.round((sentBytes / totalBytes) * 100)) : 0;
          const now = Date.now();
          if (sentBytes < totalBytes && now - lastProgressAt < 100) return;
          lastProgressAt = now;
          sendProgress(send, {
            batchId,
            phase: 'item',
            total: filePaths.length,
            index,
            name,
            status: 'uploading',
            sent_bytes: sentBytes,
            total_bytes: totalBytes,
            percent
          });
        }
      );
      // 被取消时底层上传可能还在清理，race 保证批次立刻结束；后台 Promise 单独吞掉。
      uploadPromise.catch(() => undefined);
      const file = await Promise.race([uploadPromise, cancelledPromise]);
      results.push({ name, ok: true, file });
      sendProgress(send, {
        batchId,
        phase: 'item',
        total: filePaths.length,
        index,
        name,
        status: 'done',
        sent_bytes: file.size_bytes,
        total_bytes: file.size_bytes,
        percent: 100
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
  await ensureDeviceId();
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
  if ((await refreshSession()) !== 'ok') {
    // 网络错误时 refreshSession 会保留本地 refresh token，下次启动或恢复网络后再试。
    session = null;
  }
}

export async function resetSessionForGatewayChange() {
  session = null;
  thumbnailCache.clear();
  previewCache.clear();
  await clearRefreshToken();
}

const dragFileIdPattern = /^[0-9a-f-]{36}$/i;

function parseDragInput(input: unknown) {
  const value = (input ?? {}) as {
    fileId?: unknown;
    version?: unknown;
    name?: unknown;
    size?: unknown;
  };
  if (typeof value.fileId !== 'string' || !dragFileIdPattern.test(value.fileId)) {
    throw new GatewayError('INVALID_FILE_ID', '文件标识不合法', 400);
  }
  if (typeof value.version !== 'string' || !value.version || value.version.length > 64) {
    throw new GatewayError('INVALID_FILE_VERSION', '文件版本不合法', 400);
  }
  if (typeof value.name !== 'string' || !value.name || value.name.length > 255) {
    throw new GatewayError('INVALID_FILE_NAME', '文件名不合法', 400);
  }
  const size =
    typeof value.size === 'number' && Number.isFinite(value.size) && value.size > 0
      ? Math.floor(value.size)
      : undefined;
  return { fileId: value.fileId, version: value.version, name: value.name, size };
}

function dragIconPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(app.getAppPath(), 'resources', 'icon.png');
}

// 拖拽图标允许用原图，但限制源文件大小，避免为 100MP / 大视频解码整张位图。
const DRAG_ICON_MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const dragIconExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']);
// 兜底 1×1 PNG：即使图标资源缺失也要保证 startDrag 的 icon 非空。
const DRAG_FALLBACK_ICON = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function fallbackDragIcon() {
  const packaged = nativeImage.createFromPath(dragIconPath());
  const image = packaged.isEmpty() ? nativeImage.createFromBuffer(DRAG_FALLBACK_ICON) : packaged;
  return image.resize({ width: 96, height: 96 });
}

async function dragIcon(targetPath: string) {
  // Electron 45 在 macOS 与 Windows 上都要求 startDrag 带非空 icon。
  const ext = path.extname(targetPath).slice(1).toLowerCase();
  if (!dragIconExts.has(ext)) return fallbackDragIcon();
  const stat = await fs.stat(targetPath).catch(() => null);
  if (!stat || stat.size > DRAG_ICON_MAX_SOURCE_BYTES) return fallbackDragIcon();
  const image = nativeImage.createFromPath(targetPath);
  return image.isEmpty() ? fallbackDragIcon() : image.resize({ width: 96, height: 96 });
}

function dragDownload(file: { fileId: string }) {
  return (targetPath: string) =>
    authorizedDownloadTo(`/api/v1/files/${file.fileId}/download`, targetPath).then(() => undefined);
}

const mediaFileIdPattern = /^[0-9a-f-]{36}$/i;

// 视频预览由渲染层通过 qtmedia:// 访问；主进程补上 Authorization 并转发 Range，
// 避免把访问令牌放进 URL，也不需要网关提供匿名下载。
async function fetchMediaRange(fileId: string, range: string | null, signal: AbortSignal) {
  if (!session) throw new GatewayError('AUTH_REQUIRED', '请先登录', 401);
  const baseUrl = requireGatewayUrl();
  const url = new URL(`/api/v1/files/${fileId}/download`, baseUrl);
  if (url.origin !== baseUrl) {
    throw new GatewayError('BAD_GATEWAY_URL', '网关地址不匹配', 0);
  }

  const run = (token: string) =>
    fetch(url, {
      headers: {
        authorization: `Bearer ${token}`,
        ...(range ? { range } : {})
      },
      redirect: 'error',
      credentials: 'omit',
      signal
    });

  const usedAccessToken = session.accessToken;
  let response: Response;
  try {
    response = await run(usedAccessToken);
  } catch {
    throw new GatewayError('NETWORK_ERROR', '无法连接网关，请检查局域网或联系管理员', 0);
  }
  if (response.status === 401) {
    await response.body?.cancel().catch(() => undefined);
    if (await recoverFromUnauthorized(usedAccessToken)) {
      const current = session;
      if (current) {
        try {
          response = await run(current.accessToken);
        } catch {
          throw networkError();
        }
      }
    }
  }
  return response;
}

function mediaResponseHeaders(upstream: Response) {
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'content-range']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('accept-ranges', 'bytes');
  // URL 带 mtime 版本，同一版本内可缓存；拖动进度仍会带 Range 重新请求。
  headers.set('cache-control', 'private, max-age=3600');
  return headers;
}

function registerMediaProtocol() {
  protocol.handle('qtmedia', async (request) => {
    try {
      const url = new URL(request.url);
      const fileId = url.pathname.replace(/^\/+/, '');
      if (url.hostname !== 'media' || !mediaFileIdPattern.test(fileId)) {
        return new Response(null, { status: 404 });
      }
      const upstream = await fetchMediaRange(
        fileId,
        request.headers.get('range'),
        request.signal
      );
      if (upstream.status === 416) {
        return new Response(null, { status: 416, headers: mediaResponseHeaders(upstream) });
      }
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => undefined);
        return new Response(null, { status: upstream.status });
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: mediaResponseHeaders(upstream)
      });
    } catch (error) {
      const status = error instanceof GatewayError && error.status >= 400 ? error.status : 502;
      return new Response(null, { status });
    }
  });
}

export function registerIpcHandlers() {
  registerMediaProtocol();
  ipcMain.handle('session:get', async () => ok(view()));

  ipcMain.handle('auth:login', async (_event, input: { username: string; password: string }) => {
    try {
      const currentDeviceId = await ensureDeviceId();
      const result = await request<LoginResponse>('/api/v1/auth/login', {
        method: 'POST',
        body: {
          username: input.username.trim(),
          password: input.password,
          device_id: currentDeviceId,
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
        const outcome = await refreshSession();
        if (outcome !== 'ok') {
          if (outcome === 'network') throw networkError();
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

  ipcMain.handle(
    'files:list',
    async (_event, relativePath: string, query?: string, recursive?: boolean) => {
      try {
        const params = new URLSearchParams({ path: relativePath });
        if (typeof query === 'string' && query.trim()) params.set('q', query.trim());
        if (recursive === true) params.set('recursive', '1');
        const data = await authorized<BrowseData>(`/api/v1/files?${params.toString()}`);
        return ok(data);
      } catch (error) {
        return fail(error);
      }
    }
  );

  ipcMain.handle('files:usage', async () => {
    try {
      return ok(await authorized<FileUsage>('/api/v1/files/usage'));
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

      // 视频封面要在网关侧跑 ffmpeg 抽帧，比图片缩略图慢，给足超时。
      const image = await authorizedBinary(`/api/v1/files/${fileId}/thumb`, 30_000);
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

  ipcMain.handle('files:drag-prepare', async (_event, input: unknown) => {
    try {
      const file = parseDragInput(input);
      await ensureDragFile(file, dragDownload(file));
      return ok({ ready: true as const });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('files:drag', async (event, input: unknown) => {
    try {
      const file = parseDragInput(input);
      const task = ensureDragFile(file, dragDownload(file));
      // 超过 400ms 还没准备好就放弃本次拖拽；后台继续下载，下次拖拽直接命中缓存。
      task.catch(() => undefined);
      const timeout = new Promise<null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 400);
        timer.unref();
      });
      const targetPath = await Promise.race([task, timeout]);
      if (!targetPath) {
        return fail(new GatewayError('DRAG_NOT_READY', '素材正在准备，请稍后再拖', 0));
      }
      if (event.sender.isDestroyed()) {
        return fail(new GatewayError('WINDOW_CLOSED', '面板已关闭，拖拽已取消', 0));
      }
      pinDragFile(targetPath);
      event.sender.startDrag({
        file: targetPath,
        files: [targetPath],
        icon: await dragIcon(targetPath)
      });
      return ok({ started: true as const });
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

  ipcMain.handle('phrases:upload-image', async (event, hint: unknown) => {
    try {
      if (typeof hint !== 'string' || hint.length > 120) {
        throw new GatewayError('INVALID_HINT', '配图提示不合法', 400);
      }
      setCaptureSuppressed(true);
      let picked;
      try {
        picked = await dialog.showOpenDialog({
          properties: ['openFile'],
          filters: [
            {
              name: '图片',
              extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp']
            }
          ]
        });
      } finally {
        setCaptureSuppressed(false);
      }
      if (picked.canceled || !picked.filePaths[0]) {
        return ok({ cancelled: true });
      }

      const filePath = picked.filePaths[0];
      const name = path.basename(filePath);
      const send = (progress: PhraseUploadProgress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('phrases:upload-progress', progress);
        }
      };

      send({ phase: 'start', name, percent: 0 });
      try {
        const uploaded = await authorizedPhraseImageUpload(
          filePath,
          hint.trim() || '未命名话术',
          (sentBytes, totalBytes) => {
            const percent =
              totalBytes > 0 ? Math.min(100, Math.round((sentBytes / totalBytes) * 100)) : 0;
            send({ phase: 'progress', name, percent });
          }
        );
        send({ phase: 'done', name, percent: 100 });
        return ok({ cancelled: false, uploaded });
      } catch (error) {
        send({
          phase: 'error',
          name,
          error: error instanceof GatewayError ? error.message : '上传失败'
        });
        throw error;
      }
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('phrases:take-blocks', async (_event, input: unknown) => {
    try {
      const blocks = validatePhraseTakeBlocks(input);
      const autoPaste = getPreferences().autoPaste;
      if (!autoPaste || !getPasteTarget()) {
        const fallback = await copyPhraseFallback(blocks);
        return ok({
          copied: fallback.copied,
          pasted: false,
          message: autoPaste
            ? fallback.message
            : `自动粘贴已关闭。${fallback.message}`,
          pasted_blocks: 0,
          total_blocks: blocks.length
        });
      }

      if (phraseTakeInFlight) {
        throw new GatewayError('PASTE_BUSY', '正在粘贴，请稍候', 409);
      }
      phraseTakeInFlight = true;
      let pasted = 0;
      let failedIndex: number | undefined;
      let failureMessage: string | undefined;

      try {
        for (let index = 0; index < blocks.length; index += 1) {
          const block = blocks[index];
          if (!block) {
            failedIndex = index;
            failureMessage = '话术内容不合法';
            break;
          }
          try {
            if (block.type === 'text') {
              await clipboard.writeText(block.text);
            } else {
              const image = await authorizedBinary(`/api/v1/files/${block.file_id}/content`);
              await writeImageToClipboard(image.buffer, image.contentType);
            }
            // 给剪贴板落定时间，再发按键。
            await delay(60);

            const result =
              index === 0 || !(await isTargetForeground())
                ? await restoreAndPaste()
                : await pasteWithoutActivation();
            if (!result.ok) {
              failedIndex = index;
              failureMessage = result.error;
              break;
            }
            pasted += 1;
            if (block.type === 'image') {
              void recordFileUse(block.file_id);
            }
            if (index < blocks.length - 1) {
              await delay(
                block.type === 'image' ? PHRASE_IMAGE_SETTLE_MS : PHRASE_TEXT_SETTLE_MS
              );
            }
          } catch (error) {
            failedIndex = index;
            failureMessage =
              error instanceof GatewayError ? error.message : '内容准备失败';
            break;
          }
        }
      } finally {
        phraseTakeInFlight = false;
      }

      if (failedIndex !== undefined) {
        return ok({
          copied: false,
          pasted: false,
          message: `第 ${failedIndex + 1} 段粘贴失败${failureMessage ? `：${failureMessage}` : ''}`,
          pasted_blocks: pasted,
          total_blocks: blocks.length,
          failed_index: failedIndex
        } satisfies PhraseTakeResult);
      }
      return ok({
        copied: false,
        pasted: true,
        pasted_blocks: pasted,
        total_blocks: blocks.length
      } satisfies PhraseTakeResult);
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
        // 拖出用的是原生拖拽，拖回面板时会带着缓存路径，必须挡掉，避免把临时文件再上传一份。
        const uploadable = filePaths.filter((filePath) => !isDragCachePath(filePath));
        if (uploadable.length === 0) {
          throw new GatewayError('DRAG_CACHE_DROP', '这是刚从面板拖出的素材，不能再次上传', 400);
        }
        return ok(await runUploadBatch(progressSender(event), directory, uploadable));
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
