/**
 * Sidecar HTTP 鉴权、跨站防护、载荷容错解析与会话 ID 提取纯函数模块。
 */

import { sanitizeConvId } from '../../scripts/core_state.mjs';

export const MAX_BODY_CHARS = 131072;

export function getReqHeader(req, name) {
  if (!req || !req.headers) return '';
  const h = req.headers;
  return String(
    typeof h.get === 'function' ? h.get(name) || '' : h[name] || h[name.toLowerCase()] || ''
  ).trim();
}

export function isTrustedSidecarRequest(req) {
  if (!req || !req.headers) return true;
  const secSite = getReqHeader(req, 'sec-fetch-site').toLowerCase();
  if (secSite === 'cross-site') return false;
  const origin = getReqHeader(req, 'origin');
  if (!origin || origin === 'null' || origin.startsWith('plugin://')) return true;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin);
}

export function parseBody(data) {
  if (!data) return {};
  if (typeof data === 'object') {
    return Array.isArray(data) ? {} : data;
  }
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) return {};
    if (trimmed.length > MAX_BODY_CHARS) {
      throw new Error(`请求载荷超过安全上限 (${MAX_BODY_CHARS} chars)`);
    }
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
