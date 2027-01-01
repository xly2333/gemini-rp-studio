/**
 * 工作区 -> 宿主插件目录同步与一致性校验脚本。
 *
 * 用法：
 *   node ./scripts/sync_host.mjs          # 将工作区插件文件同步至 ~/.gemini/config/plugins/gemini-rp-studio
 *   node ./scripts/sync_host.mjs --check  # 仅校验两边 SHA-256 是否完全一致（不一致返回退出码 1）
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_HOST_DIR = path.join(
  process.env.ANTIGRAVITY_GEMINI_DIR || path.join(homedir(), '.gemini'),
  'config',
  'plugins',
  'gemini-rp-studio'
);
const HOST_DIR = process.env.RP_STUDIO_HOST_PLUGIN_DIR
  ? path.resolve(process.env.RP_STUDIO_HOST_PLUGIN_DIR)
  : DEFAULT_HOST_DIR;

const SYNC_ENTRIES = [
  'plugin.json',
  'hooks.json',
  'README.md',
  'LICENSE',
  'HANDOFF.md',
  'agents',
  'assets',
  'docs',
  'prompts',
  'scripts',
  'sidecars',
  'skills',
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function collectRelativeFiles(baseDir) {
  const map = new Map();
  for (const entry of SYNC_ENTRIES) {
    const full = path.join(baseDir, entry);
    if (!existsSync(full)) continue;
    walkEntry(baseDir, full, map);
  }
  return map;
}

function walkEntry(rootDir, target, map) {
  let entries;
  try {
    entries = readdirSync(target, { withFileTypes: true });
  } catch {
    const rel = path.relative(rootDir, target).replace(/\\/g, '/');
    map.set(rel, readFileSync(target));
    return;
  }
  for (const ent of entries) {
    const child = path.join(target, ent.name);
    if (ent.isDirectory()) {
      walkEntry(rootDir, child, map);
    } else if (ent.isFile()) {
      const rel = path.relative(rootDir, child).replace(/\\/g, '/');
      map.set(rel, readFileSync(child));
    }
  }
}

function main() {
  const checkOnly = process.argv.includes('--check');
  if (path.resolve(WORKSPACE_ROOT).toLowerCase() === path.resolve(HOST_DIR).toLowerCase()) {
    console.log(`[sync_host] 当前已在宿主安装目录内运行: ${HOST_DIR}`);
    return;
  }

  const srcFiles = collectRelativeFiles(WORKSPACE_ROOT);
  const dstFiles = existsSync(HOST_DIR) ? collectRelativeFiles(HOST_DIR) : new Map();

  const diffs = [];
  for (const [rel, srcBuf] of srcFiles.entries()) {
    const dstBuf = dstFiles.get(rel);
    if (!dstBuf) {
      diffs.push(`+ missing in host: ${rel}`);
    } else if (sha256(srcBuf) !== sha256(dstBuf)) {
      diffs.push(`~ modified: ${rel}`);
    }
  }
  for (const rel of dstFiles.keys()) {
    if (!srcFiles.has(rel)) {
      diffs.push(`- extra in host: ${rel}`);
    }
  }

  if (checkOnly) {
    if (diffs.length > 0) {
      console.error(`[sync_host] 检测到 ${diffs.length} 处工作区与宿主目录不一致:`);
      for (const d of diffs) console.error(`  ${d}`);
      process.exit(1);
    }
    console.log(
      `[sync_host] OK: 工作区与宿主目录 ${srcFiles.size} 个文件 SHA-256 完全一致 (${HOST_DIR})`
    );
    return;
  }

  for (const [rel, srcBuf] of srcFiles.entries()) {
    if (srcBuf.length >= 20480) {
      console.error(`[sync_host] 拦截超限文件 (${srcBuf.length} B >= 20480 B): ${rel}`);
      process.exit(1);
    }
  }

  mkdirSync(HOST_DIR, { recursive: true });
  for (const [rel, srcBuf] of srcFiles.entries()) {
    const dstPath = path.join(HOST_DIR, rel);
    mkdirSync(path.dirname(dstPath), { recursive: true });
    const tmpPath = `${dstPath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, srcBuf);
    renameSync(tmpPath, dstPath);
  }
  for (const rel of dstFiles.keys()) {
    if (!srcFiles.has(rel)) {
      rmSync(path.join(HOST_DIR, rel), { force: true });
    }
  }
  for (const entry of SYNC_ENTRIES) {
    const srcEntry = path.join(WORKSPACE_ROOT, entry);
    const dstEntry = path.join(HOST_DIR, entry);
    if (!existsSync(srcEntry) && existsSync(dstEntry)) {
      rmSync(dstEntry, { recursive: true, force: true });
    }
  }

  console.log(
    `[sync_host] 已同步 ${srcFiles.size} 个文件 (变更 ${diffs.length} 项) -> ${HOST_DIR}`
  );
}

main();
