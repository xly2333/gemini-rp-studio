/**
 * 底层持久化路径对齐、带 PID 存活检测与 Token 防 ABA 的跨进程排他文件锁与原子读写模块。
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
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
  'Makefile',
  'requirements.txt',
  'setup.py',
  'Gemfile',
  'composer.json',
];

const LOCK_TIMEOUT_MS = 1200;
const STALE_LOCK_MIN_AGE_MS = 3500;
const STALE_LOCK_MAX_AGE_MS = 15000;
const TRANSIENT_IO_CODES = new Set(['EBUSY', 'EPERM', 'EAGAIN', 'EMFILE', 'ENFILE']);

export function sanitizeConvId(raw, fallback = '') {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(s)) return fallback;
  if (
    s === '__proto__' ||
    s === 'prototype' ||
    s === 'constructor' ||
    Object.prototype.hasOwnProperty.call(Object.prototype, s) ||
    s in Object.prototype
  ) {
    return fallback;
  }
  return s;
}

function normalizeWorkspacePath(rawDir) {
  const raw = String(rawDir || '').trim();
  if (!raw) return '';
  if (/^file:\/\//i.test(raw)) {
    try {
      return fileURLToPath(raw);
    } catch {
      try {
        const u = new URL(raw);
        let p = decodeURIComponent(u.pathname || '');
        if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) {
          p = p.slice(1);
        }
        if (u.hostname && u.hostname.toLowerCase() !== 'localhost') {
          if (/^[A-Za-z]:$/.test(u.hostname)) {
            return `${u.hostname}${p}`;
          }
          return `\\\\${u.hostname}${p.replace(/\//g, '\\')}`;
        }
        return p;
      } catch {
        const stripped = raw.replace(/^file:\/\/+/i, '');
        try {
          return decodeURIComponent(stripped);
        } catch {
          return stripped;
        }
      }
    }
  }
  return raw;
}

export function isCodeWorkspace(workspacePaths) {
  if (!Array.isArray(workspacePaths) || workspacePaths.length === 0) {
    return false;
  }
  for (const rawDir of workspacePaths) {
    const dir = normalizeWorkspacePath(rawDir);
    if (!dir) continue;
    for (const marker of CODE_REPO_MARKERS) {
      try {
        if (existsSync(path.join(dir, marker))) return true;
      } catch {}
    }
    try {
      const entries = readdirSync(dir);
      for (const name of entries) {
        if (/\.(?:sln|csproj)$/i.test(name)) return true;
      }
    } catch {}
  }
  return false;
}

function isPtrCacheDisabled(env = process.env) {
  const raw = env?.RP_STUDIO_NO_PTR_CACHE;
  if (!raw) return false;
  const s = String(raw).trim().toLowerCase();
  return s !== '' && s !== '0' && s !== 'false';
}

function getDataDirPointerFile(env = process.env) {
  const rawBase =
    String(env.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homedir(), '.gemini');
  const geminiBase = path.resolve(rawBase);
  const norm = process.platform === 'win32' ? geminiBase.toLowerCase() : geminiBase;
  const scope = createHash('sha256').update(norm).digest('hex').slice(0, 12);
  return path.join(tmpdir(), `agy-rp-studio-datadir-${scope}.ptr`);
}

function isValidCachedDataDir(rawPath) {
  if (!rawPath || /[\r\n\0]/.test(rawPath) || !path.isAbsolute(rawPath)) {
    return false;
  }
  const candidate = path.resolve(rawPath);
  const parent = path.dirname(candidate);
  if (!parent || parent === candidate) return false;
  try {
    return statSync(candidate).isDirectory();
  } catch (err) {
    if (err?.code !== 'ENOENT') return false;
  }
  try {
    return statSync(parent).isDirectory();
  } catch {
    return false;
  }
}

export function resolveDataDir(env = process.env) {
  if (env.RP_STUDIO_DATA_DIR && String(env.RP_STUDIO_DATA_DIR).trim()) {
    return path.resolve(String(env.RP_STUDIO_DATA_DIR).trim());
  }
  const ptrDisabled = isPtrCacheDisabled(env);
  const ptrFile = getDataDirPointerFile(env);
  if (env.PLUGIN_DATA && String(env.PLUGIN_DATA).trim()) {
    const resolved = path.resolve(String(env.PLUGIN_DATA).trim());
    if (!ptrDisabled) {
      try {
        let prevPtr = '';
        try {
          prevPtr = readFileSync(ptrFile, 'utf8').trim();
        } catch {}
        if (prevPtr !== resolved) {
          writeTextAtomic(ptrFile, `${resolved}\n`);
        }
      } catch {}
    }
    return resolved;
  }
  const sidecarExecDir = String(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '').trim();
  if (sidecarExecDir) {
    const match = /^(.+?)[\\/]sidecar_data(?:[\\/]|$)/i.exec(sidecarExecDir);
    if (match && match[1]) {
      return path.resolve(path.join(match[1], 'plugin_data', PLUGIN_DIR_NAME));
    }
  }
  if (!ptrDisabled) {
    try {
      const cached = readFileSync(ptrFile, 'utf8').trim();
      if (isValidCachedDataDir(cached)) {
        return path.resolve(cached);
      }
    } catch {}
  }
  const geminiBase = path.resolve(
    String(env.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homedir(), '.gemini')
  );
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
    if (age < STALE_LOCK_MIN_AGE_MS) return false;
    const raw = readFileSync(lockFile, 'utf8');
    let ownerAlive = false;
    try {
      const meta = JSON.parse(raw);
      ownerAlive = isPidAlive(meta?.pid);
    } catch {}
    if (ownerAlive && age <= STALE_LOCK_MAX_AGE_MS) {
      return false;
    }
    const st2 = statSync(lockFile);
    if (st2.mtimeMs !== st.mtimeMs || st2.size !== st.size) {
      return false;
    }
    const raw2 = readFileSync(lockFile, 'utf8');
    if (raw2 !== raw) {
      return false;
    }
    unlinkSync(lockFile);
    return true;
  } catch {
    return false;
  }
}

function releaseLockIfOwned(lockFile, expectedToken) {
  try {
    const raw = readFileSync(lockFile, 'utf8');
    const meta = JSON.parse(raw);
    if (meta && meta.token === expectedToken) {
      unlinkSync(lockFile);
    }
  } catch {}
}

export function withFileLock(targetFile, fn) {
  const lockFile = `${targetFile}.lock`;
  mkdirSync(path.dirname(targetFile), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;
  let attempt = 0;
  let lastErr = null;
  let postTimeoutReclaimRetries = 0;

  while (true) {
    try {
      const fd = openSync(lockFile, 'wx');
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), token }), 'utf8');
      } catch (writeErr) {
        try {
          closeSync(fd);
        } catch {}
        try {
          unlinkSync(lockFile);
        } catch {}
        throw writeErr;
      }
      closeSync(fd);
      acquired = true;
      break;
    } catch (err) {
      const code = err?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        lastErr = err;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const delay = Math.min(remaining, 12 + (attempt % 5) * 6);
        attempt += 1;
        sleepSyncMs(delay);
        continue;
      }
      if (code !== 'EEXIST') {
        throw err;
      }
      const reclaimed = tryReclaimStaleLock(lockFile);
      const remaining = deadline - Date.now();
      if (reclaimed && (remaining > 0 || postTimeoutReclaimRetries < 1)) {
        if (remaining <= 0) postTimeoutReclaimRetries += 1;
        attempt += 1;
        continue;
      }
      if (remaining <= 0) {
        break;
      }
      const delay = Math.min(remaining, 12 + (attempt % 5) * 6);
      attempt += 1;
      sleepSyncMs(delay);
    }
  }

  if (!acquired) {
    const suffix = lastErr?.code ? ` (${lastErr.code})` : '';
    throw new Error(`Timed out acquiring file lock (${LOCK_TIMEOUT_MS}ms)${suffix}: ${lockFile}`);
  }

  try {
    return fn();
  } finally {
    releaseLockIfOwned(lockFile, token);
  }
}

export function writeTextAtomic(filePath, text, fileMode = undefined) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const mode =
    typeof fileMode === 'number'
      ? fileMode
      : fileMode && typeof fileMode === 'object' && typeof fileMode.mode === 'number'
        ? fileMode.mode
        : undefined;
  const suffix = randomUUID().slice(0, 12);
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${suffix}.tmp`;
  let renamed = false;
  try {
    writeFileSync(
      tmpFile,
      String(text ?? ''),
      mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' }
    );
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        renameSync(tmpFile, filePath);
        renamed = true;
        return;
      } catch (err) {
        lastErr = err;
        if (err?.code !== 'EPERM' && err?.code !== 'EBUSY' && err?.code !== 'EACCES') {
          throw err;
        }
        sleepSyncMs(15 * (attempt + 1));
      }
    }
    throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
  } finally {
    if (!renamed) {
      try {
        unlinkSync(tmpFile);
      } catch {}
    }
  }
}

export function writeJsonAtomic(filePath, data, fileMode = undefined) {
  return writeTextAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, fileMode);
}

function backupCorruptFile(filePath, rawContent = '') {
  const ts = Date.now();
  let backupPath = `${filePath}.corrupt.${ts}`;
  if (existsSync(backupPath)) {
    backupPath = `${filePath}.corrupt.${ts}.${process.pid}.${randomUUID().slice(0, 6)}`;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      renameSync(filePath, backupPath);
      return backupPath;
    } catch (err) {
      if (err?.code === 'ENOENT') return '';
      if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
        sleepSyncMs(10 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try {
    writeTextAtomic(backupPath, rawContent);
    return backupPath;
  } catch {
    return '';
  }
}

export function readJsonFileSafe(filePath, fallback = () => ({})) {
  const getFallback = () => (typeof fallback === 'function' ? fallback() : fallback);
  let raw = '';
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      raw = readFileSync(filePath, 'utf8');
      lastErr = null;
      break;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return getFallback();
      }
      if (TRANSIENT_IO_CODES.has(err?.code)) {
        lastErr = err;
        sleepSyncMs(12 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  if (lastErr) {
    throw lastErr;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    if (err instanceof SyntaxError) {
      backupCorruptFile(filePath, raw);
      return getFallback();
    }
    throw err;
  }
}

function readSessionsUnlocked(sessionsFile) {
  const parsed = readJsonFileSafe(sessionsFile, () => ({}));
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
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
  try {
    statSync(sessionsFile);
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
  }
  return withFileLock(sessionsFile, () => {
    const current = readSessionsUnlocked(sessionsFile);
    if (!(cleanId in current)) return false;
    delete current[cleanId];
    writeJsonAtomic(sessionsFile, current);
    return true;
  });
}
