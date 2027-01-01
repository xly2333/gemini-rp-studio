/**
 * 工作区 -> 宿主插件目录同步与一致性校验脚本。
 *
 * 用法：
 *   node ./scripts/sync_host.mjs          # 将工作区插件文件同步至 ~/.gemini/config/plugins/gemini-rp-studio
 *   node ./scripts/sync_host.mjs --check  # 仅校验两边 SHA-256、体积门禁与无多余/违禁目录
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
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

const FORBIDDEN_HOST_ENTRIES = ['rules', 'skills', 'AGENTS.md', 'GEMINI.md'];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function collectRelativeEntries(baseDir) {
  const files = new Map();
  const dirs = new Set();
  for (const entry of SYNC_ENTRIES) {
    const full = path.join(baseDir, entry);
    if (!existsSync(full)) continue;
    walkEntry(baseDir, full, files, dirs);
  }
  return { files, dirs };
}

function walkEntry(rootDir, target, files, dirs) {
  let entries;
  try {
    entries = readdirSync(target, { withFileTypes: true });
  } catch {
    const rel = path.relative(rootDir, target).replace(/\\/g, '/');
    files.set(rel, readFileSync(target));
    return;
  }
  const relDir = path.relative(rootDir, target).replace(/\\/g, '/');
  if (relDir) dirs.add(relDir);
  for (const ent of entries) {
    const child = path.join(target, ent.name);
    if (ent.isDirectory()) {
      walkEntry(rootDir, child, files, dirs);
    } else if (ent.isFile()) {
      const rel = path.relative(rootDir, child).replace(/\\/g, '/');
      files.set(rel, readFileSync(child));
    }
  }
}

export function orderWriteEntries(entries) {
  const list = Array.isArray(entries) ? [...entries] : [];
  const regular = [];
  let hooksEntry = null;
  let pluginEntry = null;
  for (const item of list) {
    const rel = Array.isArray(item) ? item[0] : item?.rel;
    if (rel === 'plugin.json') pluginEntry = item;
    else if (rel === 'hooks.json') hooksEntry = item;
    else regular.push(item);
  }
  const ordered = [...regular];
  if (hooksEntry) ordered.push(hooksEntry);
  if (pluginEntry) ordered.push(pluginEntry);
  return ordered;
}

function pruneEmptyDirsBottomUp(baseDir, extraDirs) {
  const sorted = Array.from(extraDirs).sort((a, b) => b.length - a.length);
  for (const rel of sorted) {
    const full = path.join(baseDir, rel);
    if (!existsSync(full)) continue;
    try {
      if (readdirSync(full).length === 0) {
        rmdirSync(full);
      }
    } catch {}
  }
}

function main() {
  const checkOnly = process.argv.includes('--check');
  if (path.resolve(WORKSPACE_ROOT).toLowerCase() === path.resolve(HOST_DIR).toLowerCase()) {
    console.log(`[sync_host] 当前已在宿主安装目录内运行: ${HOST_DIR}`);
    return;
  }

  const src = collectRelativeEntries(WORKSPACE_ROOT);
  const dst = existsSync(HOST_DIR)
    ? collectRelativeEntries(HOST_DIR)
    : { files: new Map(), dirs: new Set() };

  for (const [rel, srcBuf] of src.files.entries()) {
    if (srcBuf.length >= 20480) {
      console.error(`[sync_host] 拦截超限文件 (${srcBuf.length} B >= 20480 B): ${rel}`);
      process.exit(1);
    }
  }

  const diffs = [];
  const toWrite = [];
  for (const [rel, srcBuf] of src.files.entries()) {
    const dstBuf = dst.files.get(rel);
    if (!dstBuf) {
      diffs.push(`+ missing in host: ${rel}`);
      toWrite.push([rel, srcBuf]);
    } else if (sha256(srcBuf) !== sha256(dstBuf)) {
      diffs.push(`~ modified: ${rel}`);
      toWrite.push([rel, srcBuf]);
    }
  }
  for (const rel of dst.files.keys()) {
    if (!src.files.has(rel)) {
      diffs.push(`- extra file in host: ${rel}`);
    }
  }
  const extraDirs = new Set();
  for (const relDir of dst.dirs) {
    if (!src.dirs.has(relDir)) {
      extraDirs.add(relDir);
      diffs.push(`- extra dir in host: ${relDir}`);
    }
  }
  const forbiddenFound = [];
  for (const fb of FORBIDDEN_HOST_ENTRIES) {
    const fbPath = path.join(HOST_DIR, fb);
    if (existsSync(fbPath)) {
      forbiddenFound.push(fb);
      if (!extraDirs.has(fb)) diffs.push(`! forbidden entry in host: ${fb}`);
    }
  }

  if (checkOnly) {
    if (diffs.length > 0) {
      console.error(`[sync_host] 检测到 ${diffs.length} 处工作区与宿主目录不一致:`);
      for (const d of diffs) console.error(`  ${d}`);
      process.exit(1);
    }
    console.log(
      `[sync_host] OK: 工作区与宿主目录 ${src.files.size} 个文件 SHA-256 与目录结构完全一致 (${HOST_DIR})`
    );
    return;
  }

  const orderedWrites = orderWriteEntries(toWrite);
  const manifestWrites = orderedWrites.filter(
    ([rel]) => rel === 'hooks.json' || rel === 'plugin.json'
  );
  const regularWrites = orderedWrites.filter(
    ([rel]) => rel !== 'hooks.json' && rel !== 'plugin.json'
  );

  mkdirSync(HOST_DIR, { recursive: true });
  for (const [rel, srcBuf] of regularWrites) {
    const dstPath = path.join(HOST_DIR, rel);
    mkdirSync(path.dirname(dstPath), { recursive: true });
    const tmpPath = `${dstPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmpPath, srcBuf);
      renameSync(tmpPath, dstPath);
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }
  for (const rel of dst.files.keys()) {
    if (!src.files.has(rel)) {
      rmSync(path.join(HOST_DIR, rel), { force: true });
    }
  }
  pruneEmptyDirsBottomUp(HOST_DIR, extraDirs);
  for (const fb of forbiddenFound) {
    rmSync(path.join(HOST_DIR, fb), { recursive: true, force: true });
  }
  for (const [rel, srcBuf] of manifestWrites) {
    const dstPath = path.join(HOST_DIR, rel);
    mkdirSync(path.dirname(dstPath), { recursive: true });
    const tmpPath = `${dstPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmpPath, srcBuf);
      renameSync(tmpPath, dstPath);
    } finally {
      rmSync(tmpPath, { force: true });
    }
  }

  console.log(
    `[sync_host] 已同步 ${src.files.size} 个文件 (写入 ${orderedWrites.length} 项, 总变更 ${diffs.length} 项) -> ${HOST_DIR}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
