/**
 * Sidecar HTTP 鉴权、跨站防护、载荷容错解析与会话 ID 提取纯函数模块。
 */

import { sanitizeConvId } from '../../scripts/core_state.mjs';

export const MAX_BODY_CHARS = 131072;
const ALLOWED_PLUGIN_ORIGIN_PREFIX = 'plugin://gemini-rp-studio--panel-';

function createPayloadTooLargeError() {
  const err = new Error(`请求载荷超过安全上限 (${MAX_BODY_CHARS} bytes)`);
  err.status = 413;
  return err;
}

export function getReqHeader(req, name) {
  if (!req || !req.headers) return '';
  const h = req.headers;
  if (typeof h.get === 'function') {
    return String(h.get(name) || '').trim();
  }
  const rawKey = String(name || '');
  if (!rawKey) return '';
  let val = h[rawKey];
  if (val === undefined || val === null) {
    const lower = rawKey.toLowerCase();
    val = h[lower];
    if (val === undefined || val === null) {
      for (const k of Object.keys(h)) {
        if (k.toLowerCase() === lower) {
          val = h[k];
          break;
        }
      }
    }
  }
  if (Array.isArray(val)) val = val[0];
  return String(val ?? '').trim();
}

export function isTrustedSidecarRequest(req) {
  if (!req || !req.headers) return true;
  const secSite = getReqHeader(req, 'sec-fetch-site').toLowerCase();
  if (secSite === 'cross-site') return false;
  const origin = getReqHeader(req, 'origin');
  if (!origin) return true;
  const lowerOrigin = origin.toLowerCase();
  if (lowerOrigin === 'null') return false;
  if (lowerOrigin.startsWith('plugin://')) {
    return lowerOrigin.startsWith(ALLOWED_PLUGIN_ORIGIN_PREFIX);
  }
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin)) {
    return false;
  }
  const host = getReqHeader(req, 'host');
  if (host) {
    try {
      const originUrl = new URL(origin);
      const hostUrl = new URL(`${originUrl.protocol}//${host}`);
      const defaultPort = originUrl.protocol === 'https:' ? '443' : '80';
      const originPort = originUrl.port || defaultPort;
      const hostPort = hostUrl.port || defaultPort;
      if (originPort !== hostPort) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function parseBody(data) {
  if (!data) return {};
  if (typeof data === 'object') {
    let serialized = '';
    try {
      serialized = JSON.stringify(data) || '';
    } catch {
      const err = new Error('请求载荷无法序列化');
      err.status = 400;
      throw err;
    }
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_CHARS) {
      throw createPayloadTooLargeError();
    }
    return Array.isArray(data) ? {} : data;
  }
  if (typeof data === 'string') {
    if (Buffer.byteLength(data, 'utf8') > MAX_BODY_CHARS) {
      throw createPayloadTooLargeError();
    }
    const trimmed = data.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      if (trimmed.includes('=') && !trimmed.startsWith('{')) {
        try {
          return Object.fromEntries(new URLSearchParams(trimmed));
        } catch {}
      }
      return {};
    }
  }
  return {};
}

export function extractConvIdFromUrlLike(urlStr) {
  const s = String(urlStr || '').trim();
  const qIdx = s.indexOf('?');
  if (qIdx < 0) return '';
  try {
    return sanitizeConvId(new URLSearchParams(s.slice(qIdx)).get('conversationId'), '');
  } catch {
    return '';
  }
}

export function resolveRequestConvId(req, bodyObj = null, fallbackConvId = '') {
  if (bodyObj && typeof bodyObj.conversationId === 'string') {
    const fromBody = sanitizeConvId(bodyObj.conversationId, '');
    if (fromBody) return fromBody;
  }
  const hdrConv = sanitizeConvId(getReqHeader(req, 'x-rp-conv-id'), '');
  if (hdrConv) return hdrConv;
  const urlConv = extractConvIdFromUrlLike(req?.url);
  if (urlConv) return urlConv;
  const refConv = extractConvIdFromUrlLike(getReqHeader(req, 'referer'));
  if (refConv) return refConv;
  return sanitizeConvId(fallbackConvId, '');
}
