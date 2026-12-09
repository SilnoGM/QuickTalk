#!/usr/bin/env node
// 版本号唯一来源：仓库根 VERSION。
// set 同步三端 package.json、lockfile 根版本、Compose 网关镜像 tag 与更新文案；
// check 供发版脚本和本地校验使用，任一处不一致即失败。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = ['desktop', 'gateway', 'admin'];
const SEMVER = /^\d+\.\d+\.\d+$/;
const DEFAULT_RELEASE_NOTES = '软件功能常规优化';
const GATEWAY_IMAGE_LINE = /^([ \t]*image:[ \t]*quicktalk-gateway:)(\S+)([ \t]*)$/gm;

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function readVersion(root = repoRoot) {
  const version = readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  if (!SEMVER.test(version)) {
    throw new Error(`VERSION 内容必须是 x.y.z 版本号，当前为 ${JSON.stringify(version)}`);
  }
  return version;
}

export function checkVersions(root = repoRoot) {
  const problems = [];
  let version;
  try {
    version = readVersion(root);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }

  for (const name of PACKAGES) {
    const packagePath = path.join(root, name, 'package.json');
    const lockPath = path.join(root, name, 'package-lock.json');
    try {
      const packageJson = readJson(packagePath);
      if (packageJson.version !== version) {
        problems.push(
          `${name}/package.json 版本 ${packageJson.version ?? '(缺失)'} 与 VERSION ${version} 不一致`
        );
      }
    } catch (error) {
      problems.push(`${name}/package.json 无法读取：${error instanceof Error ? error.message : error}`);
    }

    if (!existsSync(lockPath)) {
      problems.push(`${name}/package-lock.json 不存在`);
      continue;
    }
    try {
      const lock = readJson(lockPath);
      if (lock.version !== version) {
        problems.push(
          `${name}/package-lock.json 根版本 ${lock.version ?? '(缺失)'} 与 VERSION ${version} 不一致`
        );
      }
      const lockRootVersion = lock.packages?.['']?.version;
      if (lockRootVersion !== version) {
        problems.push(
          `${name}/package-lock.json packages[""].version ${lockRootVersion ?? '(缺失)'} 与 VERSION ${version} 不一致`
        );
      }
    } catch (error) {
      problems.push(
        `${name}/package-lock.json 无法读取：${error instanceof Error ? error.message : error}`
      );
    }
  }

  const composePath = path.join(root, 'deploy', 'docker-compose.yml');
  try {
    const compose = readFileSync(composePath, 'utf8');
    const tags = [...compose.matchAll(GATEWAY_IMAGE_LINE)].map((match) => match[2]);
    if (tags.length === 0) {
      problems.push('deploy/docker-compose.yml 未找到 quicktalk-gateway 镜像 tag');
    }
    for (const tag of tags) {
      if (tag !== version) {
        problems.push(
          `deploy/docker-compose.yml 网关镜像 tag ${tag} 与 VERSION ${version} 不一致`
        );
      }
    }
  } catch (error) {
    problems.push(
      `deploy/docker-compose.yml 无法读取：${error instanceof Error ? error.message : error}`
    );
  }

  const notesPath = path.join(root, 'desktop', 'resources', 'release-notes.md');
  try {
    if (!readFileSync(notesPath, 'utf8').trim()) {
      problems.push('desktop/resources/release-notes.md 为空');
    }
  } catch {
    problems.push('desktop/resources/release-notes.md 不存在');
  }

  return problems;
}

export function setVersion(root, version, { keepReleaseNotes = false } = {}) {
  if (!SEMVER.test(version)) {
    throw new Error(`版本号必须是 x.y.z：${version}`);
  }

  // 同一版本重复执行 set 时保留已写好的更新文案；只有真正升版才重置。
  const previousVersion = (() => {
    try {
      return readVersion(root);
    } catch {
      return null;
    }
  })();
  const notesReset = !keepReleaseNotes && previousVersion !== version;

  writeFileSync(path.join(root, 'VERSION'), `${version}\n`);

  for (const name of PACKAGES) {
    const packagePath = path.join(root, name, 'package.json');
    const packageJson = readJson(packagePath);
    packageJson.version = version;
    writeJson(packagePath, packageJson);

    const lockPath = path.join(root, name, 'package-lock.json');
    if (!existsSync(lockPath)) continue;
    const lock = readJson(lockPath);
    lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    writeJson(lockPath, lock);
  }

  const composePath = path.join(root, 'deploy', 'docker-compose.yml');
  const compose = readFileSync(composePath, 'utf8');
  const nextCompose = compose.replace(
    GATEWAY_IMAGE_LINE,
    (_line, prefix, _tag, suffix) => `${prefix}${version}${suffix}`
  );
  if (nextCompose === compose && !new RegExp(`quicktalk-gateway:${version}([\\s]|$)`).test(compose)) {
    throw new Error('deploy/docker-compose.yml 未找到 quicktalk-gateway 镜像 tag');
  }
  writeFileSync(composePath, nextCompose);

  if (notesReset) {
    writeFileSync(
      path.join(root, 'desktop', 'resources', 'release-notes.md'),
      `${DEFAULT_RELEASE_NOTES}\n`
    );
  }

  return { previousVersion, notesReset };
}

function printUsage() {
  console.error('用法：');
  console.error('  node scripts/version.mjs check');
  console.error('  node scripts/version.mjs set <x.y.z> [--keep-notes]');
}

function main(argv) {
  const [command, versionArg, ...rest] = argv;

  if (command === 'check') {
    const problems = checkVersions(repoRoot);
    if (problems.length > 0) {
      for (const problem of problems) console.error(`- ${problem}`);
      console.error('版本号不一致，先运行 node scripts/version.mjs set <x.y.z>');
      process.exitCode = 1;
      return;
    }
    console.log(
      `版本一致：${readVersion(repoRoot)}（desktop/gateway/admin + lockfile + compose）`
    );
    return;
  }

  if (command === 'set') {
    if (!versionArg) {
      printUsage();
      process.exitCode = 1;
      return;
    }
    const keepReleaseNotes = rest.includes('--keep-notes');
    let result;
    try {
      result = setVersion(repoRoot, versionArg, { keepReleaseNotes });
    } catch (error) {
      console.error(`错误：${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
      return;
    }
    console.log(`已统一版本：${versionArg}`);
    console.log('- desktop/gateway/admin package.json');
    console.log('- 三端 package-lock.json 根版本');
    console.log('- deploy/docker-compose.yml 网关镜像 tag');
    console.log(
      result.notesReset
        ? '- 更新文案重置为默认值；如需具体说明，编辑 desktop/resources/release-notes.md'
        : '- 保留现有更新文案'
    );
    return;
  }

  printUsage();
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
