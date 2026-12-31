/**
 * 可选免费 AI Studio API Key 隔离存储与单步 LRU 缓存 :countTokens 精确分词校准器。
 *
 * 安全铁律：
 * 1. 密钥仅存于宿主持久化目录 PLUGIN_DATA/radar_secret.json (权限 0600)，永不写入 state.json 或源码树；
 * 2. 对前端永远只返回 { configured, maskedHint } 脱敏状态，严禁回传明文；
 * 3. 请求通过 x-goog-api-key 头发送，不在 URL 拼接密钥，且同一 (convId, stepIdx, hash) 最多请求 1 次。
 */

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../../scripts/core_state.mjs';

const COUNT_TOKENS_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:countTokens';
const MAX_CACHE_ENTRIES = 64;
const exactTokenCache = new Map();

export function getRadarSecretFilePath(env = process.env) {
  return path.join(resolveDataDir(env), 'radar_secret.json');
}

function readRawApiKey(env = process.env) {
  const filePath = getRadarSecretFilePath(env);
  try {
    if (!existsSync(filePath)) return '';
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '';
  } catch {
    return '';
  }
}

export function getRadarKeyStatus(env = process.env) {
  const key = readRawApiKey(env);
  if (!key) {
    return { configured: false, maskedHint: '' };
  }
  const tail = key.slice(-4);
  return {
    configured: true,
    maskedHint: `***${tail}`,
  };
}

export function saveRadarApiKey(rawInput, env = process.env) {
  const filePath = getRadarSecretFilePath(env);
  const clean = String(rawInput ?? '').trim();
  if (!clean) {
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true });
    }
    exactTokenCache.clear();
    return getRadarKeyStatus(env);
  }
  if (clean.length < 16 || clean.length > 160 || /\s/.test(clean)) {
    throw new Error('API Key 格式无效（长度需在 16–160 位之间且不含空白字符）');
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(
    filePath,
    `${JSON.stringify({ version: 1, apiKey: clean, updatedAt: Date.now() }, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows 下忽略 POSIX chmod 差异
  }
  exactTokenCache.clear();
  return getRadarKeyStatus(env);
}

export function clearExactTokenCache() {
  exactTokenCache.clear();
}

export async function countTokensWithKeyCached({
  cacheKey = 'default',
  text = '',
  env = process.env,
  fetchFn = globalThis.fetch,
  timeoutMs = 1500,
} = {}) {
  const str = String(text || '');
  if (!str) {
    return { exactTokens: 0, source: 'empty' };
  }
  const apiKey = readRawApiKey(env);
  if (!apiKey) {
    return { exactTokens: null, source: 'local_only' };
  }
  if (typeof fetchFn !== 'function') {
    return { exactTokens: null, source: 'no_fetch' };
  }

  const scopeDir = resolveDataDir(env);
  const scopeHash = createHash('sha256').update(scopeDir).digest('hex').slice(0, 8);
  const textHash = createHash('sha256').update(str).digest('hex').slice(0, 10);
  const fullKey = `${scopeHash}::${cacheKey}::${textHash}`;
  if (exactTokenCache.has(fullKey)) {
    return {
      exactTokens: exactTokenCache.get(fullKey),
      source: 'api_cached',
    };
  }

  try {
    const res = await fetchFn(COUNT_TOKENS_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: str }] }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { exactTokens: null, source: `api_http_${res.status}` };
    }
    const data = await res.json();
    const total = Number(data?.totalTokens);
    if (!Number.isFinite(total) || total < 0) {
      return { exactTokens: null, source: 'api_bad_payload' };
    }
    if (exactTokenCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = exactTokenCache.keys().next().value;
      if (oldestKey !== undefined) exactTokenCache.delete(oldestKey);
    }
    exactTokenCache.set(fullKey, total);
    return { exactTokens: total, source: 'api_live' };
  } catch {
    return { exactTokens: null, source: 'api_timeout_fallback' };
  }
}
