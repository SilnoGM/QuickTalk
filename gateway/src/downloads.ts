import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppConfig } from './config.js';

type Platform = 'mac' | 'win';

const PLATFORM_SPECS: Record<Platform, { manifest: string; extension: string }> = {
  mac: { manifest: 'latest-mac.yml', extension: '.dmg' },
  win: { manifest: 'latest.yml', extension: '.exe' }
};

// 安装包文件名白名单：只允许字母数字开头，后续为字母数字、点、下划线、空格与连字符。
const SAFE_ARTIFACT = /^[A-Za-z0-9][A-Za-z0-9._ -]*$/;

// 安装包未就绪时直接访问的仍是浏览器，返回一个可读的页面而不是 JSON。
const UNAVAILABLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>安装包暂未就绪</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  main { max-width: 420px; padding: 32px; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; box-shadow: 0 12px 24px -16px rgba(15, 23, 42, .35); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 20px; color: #475569; font-size: 14px; line-height: 1.7; }
  a { display: inline-flex; align-items: center; height: 34px; padding: 0 14px; border-radius: 8px; background: #2563EB; color: #fff; font-size: 14px; text-decoration: none; }
</style>
</head>
<body>
<main>
  <h1>安装包暂未就绪</h1>
  <p>最新版安装包还没有发布到更新源，请稍后重试或联系管理员。</p>
  <a href="/">返回官网</a>
</main>
</body>
</html>`;

function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function parseManifest(manifest: string) {
  const fileUrls = [...manifest.matchAll(/^\s*-\s+url:\s*(.+?)\s*$/gm)].map((match) =>
    unquote(match[1] ?? '')
  );
  const pathMatch = manifest.match(/^path:\s*(.+?)\s*$/m);
  return {
    fileUrls,
    pathValue: pathMatch ? unquote(pathMatch[1] ?? '') : null
  };
}

async function resolveArtifact(config: AppConfig, platform: Platform): Promise<string | null> {
  if (!config.updatesDir) return null;
  const updatesRoot = path.resolve(config.updatesDir);
  const spec = PLATFORM_SPECS[platform];

  try {
    const manifestPath = path.resolve(updatesRoot, spec.manifest);
    if (!isInsideRoot(updatesRoot, manifestPath)) return null;
    const manifest = await fs.readFile(manifestPath, 'utf8');
    const { fileUrls, pathValue } = parseManifest(manifest);
    const candidates = pathValue ? [...fileUrls, pathValue] : fileUrls;
    const artifact = candidates.find((url) => url.toLowerCase().endsWith(spec.extension));
    if (!artifact || !SAFE_ARTIFACT.test(artifact)) return null;

    const target = path.resolve(updatesRoot, artifact);
    if (!isInsideRoot(updatesRoot, target)) return null;
    const stat = await fs.stat(target);
    if (!stat.isFile()) return null;
    return artifact;
  } catch {
    return null;
  }
}

async function sendLatest(reply: FastifyReply, config: AppConfig, platform: Platform) {
  reply.header('Cache-Control', 'no-store');
  const artifact = await resolveArtifact(config, platform);
  if (!artifact) {
    return reply.status(503).type('text/html').send(UNAVAILABLE_HTML);
  }
  return reply.redirect(`/updates/${encodeURIComponent(artifact)}`, 302);
}

export function registerDownloadRoutes(app: FastifyInstance, config: AppConfig) {
  app.get('/download/mac', async (_request, reply) => sendLatest(reply, config, 'mac'));
  app.get('/download/win', async (_request, reply) => sendLatest(reply, config, 'win'));
}
