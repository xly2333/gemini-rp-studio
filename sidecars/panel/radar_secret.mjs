/**
 * 可选免费 AI Studio API Key 隔离存储与单步 LRU 缓存 :countTokens 精确分词校准器。
 *
 * 安全铁律：
 * 1. 密钥仅存于宿主持久化目录 PLUGIN_DATA/radar_secret.json (权限 0600)，永不写入 state.json 或源码树；
 * 2. 对前端永远只返回 { configured, maskedHint } 脱敏状态，严禁回传明文；
 * 3. 请求通过 x-goog-api-key 头发送，不在 URL 拼接密钥，且同一 (convId, stepIdx, hash) 最多请求 1 次。
 */

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir, writeJsonAtomic } from '../../scripts/core_state.mjs';

const COUNT_TOKENS_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:countTokens';
const MAX_CACHE_ENTRIES = 128;
const MAX_NEG_CACHE_ENTRIES = 128;
const NEG_TTL_4XX_MS = 60 * 1000;
const NEG_TTL_TRANSIENT_MS = 30 * 1000;
const API_KEY_ASCII_RE = /^[!-~]{16,160}$/;

const exactTokenCache = new Map();
const negativeTokenCache = new Map();
const inFlightByKey = new Map();
let cacheEpoch = 0;

export function getRadarSecretFilePath(env = process.env) {
  return path.join(resolveDataDir(env), 'radar_secret.json');
}

export function getRadarSecretEpoch() {
  return cacheEpoch;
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

function setPositiveCache(fullKey, total) {
  if (exactTokenCache.has(fullKey)) {
    exactTokenCache.delete(fullKey);
  } else if (exactTokenCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = exactTokenCache.keys().next().value;
    if (oldestKey !== undefined) exactTokenCache.delete(oldestKey);
  }
  exactTokenCache.set(fullKey, total);
}

function setNegativeCache(fullKey, source, ttlMs) {
  if (negativeTokenCache.has(fullKey)) {
    negativeTokenCache.delete(fullKey);
  } else if (negativeTokenCache.size >= MAX_NEG_CACHE_ENTRIES) {
    const oldestKey = negativeTokenCache.keys().next().value;
    if (oldestKey !== undefined) negativeTokenCache.delete(oldestKey);
  }
  negativeTokenCache.set(fullKey, { source, expiresAt: Date.now() + ttlMs });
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

export function clearExactTokenCache() {
  exactTokenCache.clear();
  negativeTokenCache.clear();
  inFlightByKey.clear();
  cacheEpoch += 1;
}

export function saveRadarApiKey(rawInput, env = process.env) {
  const filePath = getRadarSecretFilePath(env);
  const clean = String(rawInput ?? '').trim();
  if (!clean) {
    if (existsSync(filePath)) {
      rmSync(filePath, { force: true });
    }
    clearExactTokenCache();
    return getRadarKeyStatus(env);
  }
  if (!API_KEY_ASCII_RE.test(clean)) {
    throw new Error('API Key 格式无效（需为 16–160 位可打印 ASCII 字符且不含空白）');
  }
  writeJsonAtomic(
    filePath,
    { version: 1, apiKey: clean, updatedAt: Date.now() },
    0o600
  );
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows 下忽略 POSIX chmod 差异
  }
  clearExactTokenCache();
  return getRadarKeyStatus(env);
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
    const cachedVal = exactTokenCache.get(fullKey);
    exactTokenCache.delete(fullKey);
    exactTokenCache.set(fullKey, cachedVal);
    return {
      exactTokens: cachedVal,
      source: 'api_cached',
    };
  }

  const negHit = negativeTokenCache.get(fullKey);
  if (negHit) {
    if (Date.now() < negHit.expiresAt) {
      return { exactTokens: null, source: negHit.source };
    }
    negativeTokenCache.delete(fullKey);
  }

  if (inFlightByKey.has(fullKey)) {
    return inFlightByKey.get(fullKey);
  }

  const epochAtStart = cacheEpoch;
  const task = (async () => {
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
        const source = `api_http_${res.status}`;
        if (epochAtStart === cacheEpoch) {
          const ttl = res.status >= 400 && res.status < 500 ? NEG_TTL_4XX_MS : NEG_TTL_TRANSIENT_MS;
          setNegativeCache(fullKey, source, ttl);
        }
        return { exactTokens: null, source };
      }
      const data = await res.json();
      const total = Number(data?.totalTokens);
      if (!Number.isFinite(total) || total < 0) {
        if (epochAtStart === cacheEpoch) {
          setNegativeCache(fullKey, 'api_bad_payload', NEG_TTL_TRANSIENT_MS);
        }
        return { exactTokens: null, source: 'api_bad_payload' };
      }
      if (epochAtStart === cacheEpoch) {
        negativeTokenCache.delete(fullKey);
        setPositiveCache(fullKey, total);
      }
      return { exactTokens: total, source: 'api_live' };
    } catch {
      if (epochAtStart === cacheEpoch) {
        setNegativeCache(fullKey, 'api_timeout_fallback', NEG_TTL_TRANSIENT_MS);
      }
      return { exactTokens: null, source: 'api_timeout_fallback' };
    }
  })().finally(() => {
    if (inFlightByKey.get(fullKey) === task) {
      inFlightByKey.delete(fullKey);
    }
  });

  inFlightByKey.set(fullKey, task);
  return task;
}
