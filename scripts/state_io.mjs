/**
 * 底层持久化路径对齐、带 PID 存活检测的跨进程排他文件锁与原子 JSON 读写模块。
 */

import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = process.env.PLUGIN_ROOT
  ? path.resolve(process.env.PLUGIN_ROOT)
  : path.resolve(SCRIPT_DIR, '..');
export const PLUGIN_DIR_NAME = path.basename(PLUGIN_ROOT) || 'gemini-rp-studio';
export const BUILTIN_PROMPTS_DIR = path.join(PLUGIN_ROOT, 'prompts');

const CODE_REPO_MARKERS = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'CMakeLists.txt',
];

export function sanitizeConvId(raw, fallback = '') {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(s)) return fallback;
  return s;
}

export function isCodeWorkspace(workspacePaths) {
  if (!Array.isArray(workspacePaths) || workspacePaths.length === 0) {
    return false;
  }
  for (const rawDir of workspacePaths) {
    const dir = String(rawDir || '').trim();
    if (!dir) continue;
    for (const marker of CODE_REPO_MARKERS) {
      try {
        if (existsSync(path.join(dir, marker))) return true;
      } catch {}
    }
  }
  return false;
}

function getDataDirPointerFile(env = process.env) {
  const geminiBase =
    String(env.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homedir(), '.gemini');
  const norm = process.platform === 'win32' ? geminiBase.toLowerCase() : geminiBase;
  const scope = createHash('sha256').update(norm).digest('hex').slice(0, 12);
  return path.join(tmpdir(), `agy-rp-studio-datadir-${scope}.ptr`);
}

export function resolveDataDir(env = process.env) {
  if (env.RP_STUDIO_DATA_DIR && String(env.RP_STUDIO_DATA_DIR).trim()) {
    return path.resolve(String(env.RP_STUDIO_DATA_DIR).trim());
  }
  const ptrFile = getDataDirPointerFile(env);
  if (env.PLUGIN_DATA && String(env.PLUGIN_DATA).trim()) {
    const resolved = path.resolve(String(env.PLUGIN_DATA).trim());
    if (!env.RP_STUDIO_NO_PTR_CACHE) {
      try {
        const prevPtr = existsSync(ptrFile) ? readFileSync(ptrFile, 'utf8').trim() : '';
        if (prevPtr !== resolved) {
          writeFileSync(ptrFile, `${resolved}\n`, 'utf8');
        }
      } catch {}
    }
    return resolved;
  }
  try {
    if (existsSync(ptrFile)) {
      const cached = readFileSync(ptrFile, 'utf8').trim();
      if (cached) return path.resolve(cached);
    }
  } catch {}
  const sidecarExecDir = String(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '').trim();
  if (sidecarExecDir) {
    const match = /^(.+?)[\\/]sidecar_data(?:[\\/]|$)/i.exec(sidecarExecDir);
    if (match && match[1]) {
      return path.join(match[1], 'plugin_data', PLUGIN_DIR_NAME);
    }
  }
  const geminiBase =
    String(env.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homedir(), '.gemini');
  const agyAppDir = path.join(geminiBase, 'antigravity');
  if (existsSync(agyAppDir)) {
    return path.join(agyAppDir, 'plugin_data', PLUGIN_DIR_NAME);
  }
  return path.join(PLUGIN_ROOT, '.data');
}

export function getStatePaths(env = process.env) {
  const dataDir = resolveDataDir(env);
  return {
    dataDir,
    stateFile: path.join(dataDir, 'state.json'),
    sessionsFile: path.join(dataDir, 'sessions.json'),
    convStatesFile: path.join(dataDir, 'conv_states.json'),
    loreFile: path.join(dataDir, 'lore.json'),
    customPromptsDir: path.join(dataDir, 'prompts'),
  };
}

export function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function tryReclaimStaleLock(lockFile) {
  try {
    const st = statSync(lockFile);
    const age = Date.now() - Number(st.mtimeMs || 0);
    if (age < 3500) return;
    let ownerAlive = false;
    try {
      const meta = JSON.parse(readFileSync(lockFile, 'utf8'));
      ownerAlive = isPidAlive(meta?.pid);
    } catch {}
    if (!ownerAlive || age > 15000) {
      rmSync(lockFile, { force: true });
    }
  } catch {}
}

export function withFileLock(targetFile, fn) {
  const lockFile = `${targetFile}.lock`;
  mkdirSync(path.dirname(targetFile), { recursive: true });
  let acquired = false;
  for (let i = 0; i < 24; i += 1) {
    try {
      const fd = openSync(lockFile, 'wx');
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
      } finally {
        closeSync(fd);
      }
      acquired = true;
      break;
    } catch {
      tryReclaimStaleLock(lockFile);
      sleepSyncMs(10 + (i % 5) * 4);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        unlinkSync(lockFile);
      } catch {}
    }
  }
}

export function writeJsonAtomic(filePath, data, fileMode = undefined) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  writeFileSync(
    tmpFile,
    payload,
    fileMode !== undefined ? { encoding: 'utf8', mode: fileMode } : { encoding: 'utf8' }
  );
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      renameSync(tmpFile, filePath);
      return;
    } catch (err) {
      lastErr = err;
      sleepSyncMs(15 * (attempt + 1));
    }
  }
  try {
    unlinkSync(tmpFile);
  } catch {}
  throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
}

function readSessionsUnlocked(sessionsFile) {
  try {
    if (!existsSync(sessionsFile)) return {};
    const parsed = JSON.parse(readFileSync(sessionsFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function trimSessionsMap(sessions, maxEntries = 200) {
  const entries = Object.entries(sessions || {}).filter(
    ([k, v]) => k && v && typeof v === 'object'
  );
  if (entries.length > maxEntries) {
    entries.sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));
    entries.length = maxEntries;
  }
  return Object.fromEntries(entries);
}

export function loadSessions(env = process.env) {
  const { sessionsFile } = getStatePaths(env);
  return readSessionsUnlocked(sessionsFile);
}

export function saveSessions(sessions, maxEntries = 200, env = process.env) {
  const { sessionsFile } = getStatePaths(env);
  return withFileLock(sessionsFile, () => {
    const trimmed = trimSessionsMap(sessions, maxEntries);
    writeJsonAtomic(sessionsFile, trimmed);
    return trimmed;
  });
}

/**
 * 并发安全的单会话指纹记录原子更新（防止多标签页同时发首条消息时互相覆盖指纹）。
 */
export function updateSessionRecord(convId, record, maxEntries = 200, env = process.env) {
  const cleanId = sanitizeConvId(convId, 'default');
  const { sessionsFile } = getStatePaths(env);
  return withFileLock(sessionsFile, () => {
    const current = readSessionsUnlocked(sessionsFile);
    current[cleanId] = record;
    const trimmed = trimSessionsMap(current, maxEntries);
    writeJsonAtomic(sessionsFile, trimmed);
    return trimmed[cleanId] || record;
  });
}

export function clearSessionRecord(convId, env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  if (!cleanId) return false;
  const { sessionsFile } = getStatePaths(env);
  if (!existsSync(sessionsFile)) return false;
  return withFileLock(sessionsFile, () => {
    const current = readSessionsUnlocked(sessionsFile);
    if (!(cleanId in current)) return false;
    delete current[cleanId];
    writeJsonAtomic(sessionsFile, current);
    return true;
  });
}
