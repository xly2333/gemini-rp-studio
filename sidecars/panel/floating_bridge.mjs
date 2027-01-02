/**
 * 本地受保护回环悬浮窗镜像桥接服务 (floating_bridge.mjs)。
 * 参照 usage-monitor 双栖模式：仅绑定 127.0.0.1 随机端口 + 一次性 256-bit 内存随机 Token，
 * 使用 crypto.timingSafeEqual 鉴权，零落盘、零日志泄露，为主窗口顶栏悬浮窗 iframe 提供完整面板与 /api/*。
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { MAX_BODY_CHARS } from './http_security.mjs';

function safeEqualToken(expected, candidate) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(candidate || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractToken(req, parsedUrl, allowReferer = false) {
  const qTok = parsedUrl.searchParams.get('token');
  if (qTok) return qTok;
  const hTok = req.headers['x-sidecar-token'];
  if (hTok) return String(Array.isArray(hTok) ? hTok[0] : hTok).trim();
  const ref = allowReferer ? req.headers.referer : '';
  if (ref) {
    try {
      const refUrl = new URL(String(ref));
      if (isAllowedHost(refUrl.host, parsedUrl.port)) {
        const refTok = refUrl.searchParams.get('token');
        if (refTok) return refTok;
      }
    } catch {}
  }
  return '';
}

function isAllowedLoopbackOrigin(origin, expectedPort) {
  if (!origin) return true;
  const low = String(origin).trim().toLowerCase();
  if (low === 'null') return false;
  const m = low.match(/^(https?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/);
  if (!m) return false;
  const originPort = m[2] ? Number(m[2]) : m[1] === 'https' ? 443 : 80;
  if (expectedPort && originPort !== Number(expectedPort)) return false;
  return true;
}

function isAllowedHost(host, expectedPort) {
  if (!host) return false;
  const clean = String(host).trim().toLowerCase();
  return (
    clean === `127.0.0.1:${expectedPort}` ||
    clean === `localhost:${expectedPort}` ||
    clean === `[::1]:${expectedPort}`
  );
}

function buildPreloadCompatScript(token) {
  const safeTok = JSON.stringify(String(token || ''));
  return `(() => {
  'use strict';
  const sp = new URLSearchParams(window.location.search || '');
  window.__ANTIGRAVITY_SIDECAR_CONFIG__ = {
    token: sp.get('token') || ${safeTok},
    conversationId: (sp.get('conversationId') || '').trim(),
    floating: sp.get('floating') === '1',
  };
  if (sp.get('floating') === '1') {
    document.documentElement.dataset.floating = '1';
  }
  const syncTheme = () => {
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  };
  syncTheme();
  try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme); } catch {}
})();\n`;
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_CHARS) {
        settled = true;
        const err = new Error(`请求载荷超过安全上限 (${MAX_BODY_CHARS} bytes)`);
        err.status = 413;
        try { req.pause(); } catch {}
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function injectFloatingHtmlAttr(out, reqUrl) {
  try {
    const ctype = String(out?.contentType || out?.headers?.['Content-Type'] || '').toLowerCase();
    if (!ctype.includes('text/html')) return out;
    const isFloating = reqUrl?.searchParams?.get('floating') === '1';
    if (!isFloating) return out;
    const body = String(out?.body ?? '');
    if (!body.includes('<html') || body.includes('data-floating="1"')) return out;
    return {
      ...out,
      body: body.replace('<html ', '<html data-floating="1" '),
    };
  } catch {
    return out;
  }
}

const MAX_CAPSULE_ORIGINS = 32;
const CAPSULE_LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+$/i;

function normalizeAllowedCapsuleOrigin(rawOrigin) {
  const text = String(rawOrigin || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  if (CAPSULE_LOOPBACK_ORIGIN_RE.test(text)) {
    try {
      return new URL(text).origin;
    } catch {
      return '';
    }
  }
  if (/^vscode-file:\/\/vscode-app$/i.test(text)) {
    return 'vscode-file://vscode-app';
  }
  return '';
}

function applyCapsuleCorsHeaders(res, origin) {
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('Vary', 'Origin');
}

function sendSdkResponse(res, sdkRes, extraHeaders = null) {
  const status = Number(sdkRes?.status || 200);
  const headers = {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    ...(sdkRes?.headers && typeof sdkRes.headers === 'object' ? sdkRes.headers : {}),
    ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {}),
  };
  const ctype = sdkRes?.contentType || headers['Content-Type'] || 'application/octet-stream';
  headers['Content-Type'] = ctype;
  const body = sdkRes?.body ?? '';
  res.writeHead(status, headers);
  res.end(body);
}

export function createFloatingBridge({ pages = new Map(), apis = new Map() } = {}) {
  const token = randomBytes(32).toString('hex');
  const allowedCapsuleOrigins = new Set();
  let server = null;
  let port = 0;

  function allowCapsuleOrigin(rawOrigin) {
    const norm = normalizeAllowedCapsuleOrigin(rawOrigin);
    if (!norm) return false;
    if (!allowedCapsuleOrigins.has(norm) && allowedCapsuleOrigins.size >= MAX_CAPSULE_ORIGINS) {
      const oldest = allowedCapsuleOrigins.values().next().value;
      if (oldest !== undefined) allowedCapsuleOrigins.delete(oldest);
    }
    allowedCapsuleOrigins.add(norm);
    return true;
  }

  async function handleRequest(req, res) {
    if (!isAllowedHost(req.headers.host, port)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden host' }));
      return;
    }
    const origin = req.headers.origin ? String(req.headers.origin) : '';
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = parsedUrl.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    if (pathname === '/api/capsule') {
      const normOrigin = normalizeAllowedCapsuleOrigin(origin);
      const isVerifiedOrigin = Boolean(normOrigin && allowedCapsuleOrigins.has(normOrigin));
      const isCapsuleOriginOk = isAllowedLoopbackOrigin(origin, port) || isVerifiedOrigin;
      if (!isCapsuleOriginOk) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
        return;
      }
      if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site' && !isVerifiedOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-site request' }));
        return;
      }
      const corsOrigin = normOrigin || origin;
      if (corsOrigin && isVerifiedOrigin) {
        applyCapsuleCorsHeaders(res, corsOrigin);
      } else if (corsOrigin && isAllowedLoopbackOrigin(origin, port)) {
        applyCapsuleCorsHeaders(res, corsOrigin);
      }
      if (method === 'OPTIONS') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
        return;
      }
      const provided = extractToken(req, parsedUrl, false);
      if (!safeEqualToken(token, provided)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const handler = apis.get('POST:/api/capsule');
      if (!handler) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
        return;
      }
      let inputData = {};
      try {
        inputData = await readRequestBody(req);
      } catch (err) {
        const st = err?.status === 413 ? 413 : 400;
        res.writeHead(st, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'close',
        });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Bad request' }), () => {
          try { req.destroy(); } catch {}
        });
        return;
      }
      req.__rpFloatingBridgeAuthed = true;
      req.__rpCapsuleAuthed = true;
      const out = await handler(inputData, req);
      sendSdkResponse(res, out);
      return;
    }

    if (!isAllowedLoopbackOrigin(origin, port)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
      return;
    }
    const isStaticPageGet = method === 'GET' && pages.has(pathname);
    const isCrossSite = String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site';
    const isIframePageNav =
      isStaticPageGet && String(req.headers['sec-fetch-dest'] || '').toLowerCase() === 'iframe';
    if (isCrossSite && !isIframePageNav) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-site request' }));
      return;
    }

    if (pathname === '/preload.js' && method === 'GET') {
      const provided = extractToken(req, parsedUrl, true);
      if (!safeEqualToken(token, provided)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unauthorized');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(buildPreloadCompatScript(token));
      return;
    }

    const provided = extractToken(req, parsedUrl, isStaticPageGet && !isCrossSite);
    if (!safeEqualToken(token, provided)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }

    if (isStaticPageGet) {
      const handler = pages.get(pathname);
      const out = injectFloatingHtmlAttr(await handler(req), parsedUrl);
      sendSdkResponse(res, {
        ...out,
        headers: { 'Referrer-Policy': 'same-origin', ...(out?.headers || {}) },
      });
      return;
    }

    const apiKey = `${method}:${pathname}`;
    if (apis.has(apiKey)) {
      const handler = apis.get(apiKey);
      let inputData = {};
      if (method === 'GET') {
        inputData = Object.fromEntries(parsedUrl.searchParams.entries());
      } else {
        try {
          inputData = await readRequestBody(req);
        } catch (err) {
          const st = err?.status === 413 ? 413 : 400;
          res.writeHead(st, {
            'Content-Type': 'application/json; charset=utf-8',
            Connection: 'close',
          });
          res.end(JSON.stringify({ ok: false, error: err?.message || 'Bad request' }), () => {
            try { req.destroy(); } catch {}
          });
          return;
        }
      }
      req.__rpFloatingBridgeAuthed = true;
      const out = await handler(inputData, req);
      sendSdkResponse(res, out);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  }

  return {
    start() {
      if (server) return Promise.resolve(this.getInfo());
      return new Promise((resolve) => {
        const srv = http.createServer((req, res) => {
          void handleRequest(req, res).catch(() => {
            if (!res.headersSent) {
              res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, error: 'Internal bridge error' }));
            }
          });
        });
        srv.on('error', () => {
          server = null;
          port = 0;
          resolve(null);
        });
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          if (addr && typeof addr === 'object' && addr.port) {
            server = srv;
            port = addr.port;
            resolve(this.getInfo());
          } else {
            resolve(null);
          }
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        if (!server) {
          resolve();
          return;
        }
        const s = server;
        server = null;
        port = 0;
        s.close(() => resolve());
      });
    },
    allowCapsuleOrigin,
    getInfo() {
      if (!server || !port) return null;
      return {
        port,
        token,
        origin: `http://127.0.0.1:${port}`,
      };
    },
  };
}
