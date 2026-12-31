import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { sanitizeDelimiter } from '../../scripts/core_state.mjs';

/**
 * 浏览器端幂等 DOM 隐身清洗与干净复制引擎。
 * 同时供 CDP Runtime.evaluate 序列化注入、离线 app.asar 备选注入与自动化 DOM 自测直接调用。
 */
export function installDomCleanerInWindow(win, initialDelimiter = '@@', initialEnabled = true) {
  const doc = win && win.document;
  if (!doc || !doc.documentElement) {
    return { status: 'no_document' };
  }
  if (
    doc.documentElement.dataset?.rpStudioPanel === 'true' ||
    doc.title === 'RP Studio'
  ) {
    return { skipped: 'self_panel' };
  }

  function escapeRe(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildRegex(delim) {
    return new RegExp(`[ \\t]*${escapeRe(delim)}[ \\t]*`, 'g');
  }

  if (win.__rpStudioCleaner && typeof win.__rpStudioCleaner.update === 'function') {
    win.__rpStudioCleaner.update(initialDelimiter, initialEnabled);
    return {
      status: 'updated',
      enabled: win.__rpStudioCleaner.enabled,
      delimiter: win.__rpStudioCleaner.delimiter,
    };
  }

  const SKIP_TAGS = new Set([
    'PRE',
    'CODE',
    'TEXTAREA',
    'INPUT',
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
  ]);

  const pendingTimers = new WeakMap();
  const partialRetryCounts = new WeakMap();

  const api = {
    delimiter: String(initialDelimiter || '@@'),
    enabled: Boolean(initialEnabled),
    regex: buildRegex(initialDelimiter || '@@'),
    observer: null,
  };

  function isProtectedNode(node) {
    if (!node) return true;
    let cur = node.nodeType === 1 ? node : node.parentElement;
    if (!cur) return true;
    while (cur) {
      const tag = cur.tagName ? cur.tagName.toUpperCase() : '';
      if (SKIP_TAGS.has(tag)) return true;
      if (cur.isContentEditable === true) return true;
      if (typeof cur.getAttribute === 'function') {
        const ce = cur.getAttribute('contenteditable');
        if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
        if (cur.getAttribute('data-rp-raw') === 'true') return true;
      }
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
        cur = root && root.host ? root.host : null;
      }
    }
    return false;
  }

  function getTrailingPartialLength(text, delim) {
    if (!text || !delim || delim.length < 2) return 0;
    for (let k = delim.length - 1; k >= 1; k -= 1) {
      if (text.endsWith(delim.slice(0, k))) {
        return k;
      }
    }
    return 0;
  }

  function tryBridgeSplitSibling(textNode, partialLen) {
    const delim = api.delimiter;
    const remainder = delim.slice(partialLen);
    let next = textNode.nextSibling;
    while (next && next.nodeType === 3 && next.nodeValue === '') {
      next = next.nextSibling;
    }
    if (!next || next.nodeType !== 3 || isProtectedNode(next)) return false;
    const nextVal = next.nodeValue || '';
    if (!nextVal.startsWith(remainder)) return false;

    const leftBase = (textNode.nodeValue || '').slice(0, -partialLen).replace(/[ \t]+$/, '');
    const rightBase = nextVal.slice(remainder.length).replace(/^[ \t]+/, '');
    if (textNode.nodeValue !== leftBase) textNode.nodeValue = leftBase;
    const rightCleaned = rightBase.replace(api.regex, '');
    if (next.nodeValue !== rightCleaned) next.nodeValue = rightCleaned;
    return true;
  }

  function schedulePartialRecheck(textNode) {
    if (pendingTimers.has(textNode)) return;
    const retries = partialRetryCounts.get(textNode) || 0;
    if (retries >= 3) return;
    partialRetryCounts.set(textNode, retries + 1);
    const timerId = setTimeout(() => {
      pendingTimers.delete(textNode);
      if (!api.enabled || !textNode.isConnected) return;
      cleanTextNode(textNode, true);
    }, 120);
    pendingTimers.set(textNode, timerId);
  }

  function cleanTextNode(textNode, fromDelayedCheck = false) {
    if (!api.enabled || !api.delimiter) return;
    if (!textNode || textNode.nodeType !== 3) return;
    const raw = textNode.nodeValue;
    if (!raw) return;
    if (isProtectedNode(textNode)) return;

    let working = raw;
    if (working.includes(api.delimiter)) {
      working = working.replace(api.regex, '');
    }

    const partialLen = getTrailingPartialLength(working, api.delimiter);
    if (partialLen > 0) {
      if (working !== raw) {
        textNode.nodeValue = working;
      }
      if (!tryBridgeSplitSibling(textNode, partialLen) && !fromDelayedCheck) {
        schedulePartialRecheck(textNode);
      }
      return;
    }

    if (working !== raw) {
      textNode.nodeValue = working;
    }
  }

  function scanSubtree(root) {
    if (!api.enabled || !root) return;
    if (root.nodeType === 3) {
      cleanTextNode(root, false);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1 && isProtectedNode(root)) return;

    const filter = win.NodeFilter ? win.NodeFilter.SHOW_TEXT : 4;
    const walker = doc.createTreeWalker(root, filter);
    const nodes = [];
    let current = walker.nextNode();
    while (current) {
      nodes.push(current);
      current = walker.nextNode();
    }
    for (const n of nodes) {
      cleanTextNode(n, false);
    }
  }

  function cleanCopyPayload(rawText, contextNode = null) {
    if (!api.enabled || !api.delimiter || typeof rawText !== 'string') return rawText;
    if (contextNode && isProtectedNode(contextNode)) return rawText;
    if (!rawText.includes(api.delimiter)) return rawText;
    return rawText.replace(api.regex, '');
  }

  function onCopy(ev) {
    if (!api.enabled || !api.delimiter) return;
    const active = doc.activeElement;
    if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
      return;
    }
    if (ev.target && isProtectedNode(ev.target)) {
      return;
    }
    const sel = typeof win.getSelection === 'function' ? win.getSelection() : null;
    if (!sel || sel.isCollapsed) return;
    if (
      sel.anchorNode &&
      sel.focusNode &&
      isProtectedNode(sel.anchorNode) &&
      isProtectedNode(sel.focusNode)
    ) {
      return;
    }
    const selectedText = sel.toString();
    if (!selectedText || !selectedText.includes(api.delimiter)) return;
    if (ev.clipboardData && typeof ev.clipboardData.setData === 'function') {
      ev.clipboardData.setData('text/plain', selectedText.replace(api.regex, ''));
      ev.preventDefault();
    }
  }

  doc.addEventListener('copy', onCopy, true);

  if (typeof win.MutationObserver === 'function') {
    api.observer = new win.MutationObserver((mutations) => {
      if (!api.enabled) return;
      for (const m of mutations) {
        if (m.type === 'characterData') {
          cleanTextNode(m.target, false);
        } else if (m.type === 'childList' && m.addedNodes) {
          for (const added of m.addedNodes) {
            scanSubtree(added);
            if (
              added.nodeType === 3 &&
              added.previousSibling &&
              added.previousSibling.nodeType === 3
            ) {
              cleanTextNode(added.previousSibling, true);
            }
          }
        }
      }
    });
    api.observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  api.scanNow = () => scanSubtree(doc.body || doc.documentElement);
  api.cleanCopyPayload = cleanCopyPayload;
  api.isProtectedNode = isProtectedNode;
  api.update = (nextDelimiter, nextEnabled) => {
    const cleanDelim = String(nextDelimiter || '@@').trim() || '@@';
    api.delimiter = cleanDelim;
    api.enabled = Boolean(nextEnabled);
    api.regex = buildRegex(cleanDelim);
    if (api.enabled) {
      api.scanNow();
    }
  };
  api.destroy = () => {
    api.enabled = false;
    if (api.observer) api.observer.disconnect();
    doc.removeEventListener('copy', onCopy, true);
    delete win.__rpStudioCleaner;
  };

  win.__rpStudioCleaner = api;
  if (api.enabled) {
    api.scanNow();
  }
  return {
    status: 'installed',
    enabled: api.enabled,
    delimiter: api.delimiter,
  };
}

export function buildClientCleanerScript(delimiter = '@@', enabled = true) {
  const safeDelim = sanitizeDelimiter(delimiter, '@@');
  return `(${installDomCleanerInWindow.toString()})(globalThis, ${JSON.stringify(safeDelim)}, ${Boolean(enabled)});`;
}

export function getDevToolsPortFileCandidates(env = process.env) {
  if (env.ANTIGRAVITY_DEVTOOLS_PORT_FILE) {
    return [path.resolve(env.ANTIGRAVITY_DEVTOOLS_PORT_FILE)];
  }
  const home = homedir();
  if (process.platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [
      path.join(appData, 'Antigravity', 'DevToolsActivePort'),
      path.join(appData, 'Antigravity IDE', 'DevToolsActivePort'),
    ];
  }
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    ];
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    path.join(xdg, 'Antigravity', 'DevToolsActivePort'),
    path.join(xdg, 'antigravity', 'DevToolsActivePort'),
  ];
}

export function readActivePortInfo(env = process.env) {
  for (const filePath of getDevToolsPortFileCandidates(env)) {
    try {
      if (!existsSync(filePath)) continue;
      const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
      const port = Number((lines[0] || '').trim());
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        return {
          found: true,
          port,
          wsPath: (lines[1] || '').trim(),
          portFile: filePath,
        };
      }
    } catch {
      // 继续尝试下一个候选文件
    }
  }
  return {
    found: false,
    port: null,
    wsPath: '',
    portFile: getDevToolsPortFileCandidates(env)[0] || '',
  };
}

export async function fetchJsonWithTimeout(url, timeoutMs = 800) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

export function evaluateOverCdpWebSocket(
  wsUrl,
  expression,
  timeoutMs = 1500,
  awaitPromise = false
) {
  return new Promise((resolve, reject) => {
    const WS = globalThis.WebSocket;
    if (typeof WS !== 'function') {
      reject(new Error('Global WebSocket unavailable in current Node runtime'));
      return;
    }
    let settled = false;
    const ws = new WS(wsUrl);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {}
      reject(new Error('CDP WebSocket timeout'));
    }, timeoutMs);

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    ws.addEventListener('open', () => {
      try {
        ws.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: {
              expression,
              returnByValue: true,
              ...(awaitPromise ? { awaitPromise: true } : {}),
            },
          })
        );
      } catch (err) {
        finish(err);
      }
    });

    ws.addEventListener('message', (event) => {
      try {
        const text = typeof event.data === 'string' ? event.data : String(event.data || '');
        const msg = JSON.parse(text);
        if (msg.id === 1) {
          if (msg.error) {
            finish(new Error(msg.error.message || 'Runtime.evaluate error'));
          } else {
            finish(null, msg.result?.result?.value ?? null);
          }
        }
      } catch (err) {
        finish(err);
      }
    });

    ws.addEventListener('error', () => {
      finish(new Error('CDP WebSocket connection error'));
    });

    ws.addEventListener('close', () => {
      if (!settled) {
        finish(new Error('CDP WebSocket closed before response'));
      }
    });
  });
}

function isEligibleChatTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (!['page', 'webview', 'iframe'].includes(target.type)) return false;
  if (!target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  if (
    !url ||
    url === 'about:blank' ||
    url.startsWith('data:') ||
    url.startsWith('plugin://') ||
    url.startsWith('devtools://') ||
    url.startsWith('chrome-devtools://')
  ) {
    return false;
  }
  const title = String(target.title || '').trim();
  if (title === 'RP Studio') return false;
  return true;
}

export class CdpCleanerDaemon {
  constructor({ getState, pollIntervalMs = 3000 } = {}) {
    this.getState = getState;
    this.pollIntervalMs = pollIntervalMs;
    this.timer = null;
    this.syncInFlight = null;
    this.negativePortCache = new Map();
    this.status = {
      portStatus: 'idle',
      port: null,
      portFile: '',
      connectedWindows: 0,
      targets: [],
      lastSyncAt: 0,
      lastError: '',
    };
  }

  start() {
    if (this.timer) return;
    void this.syncNow();
    this.timer = setInterval(() => {
      void this.syncNow();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    return { ...this.status };
  }

  async syncNow(overrideDelimiter, overrideEnabled) {
    if (this.syncInFlight) {
      return this.syncInFlight;
    }
    this.syncInFlight = this._runSync(overrideDelimiter, overrideEnabled).finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  async _runSync(overrideDelimiter, overrideEnabled) {
    const currentState = typeof this.getState === 'function' ? this.getState() : {};
    const delimiter = sanitizeDelimiter(
      overrideDelimiter !== undefined ? overrideDelimiter : currentState.delimiter,
      '@@'
    );
    const enabled =
      overrideEnabled !== undefined
        ? Boolean(overrideEnabled)
        : Boolean(currentState.cdpCleanerEnabled ?? true);

    const portInfo = readActivePortInfo();
    if (!portInfo.found || !portInfo.port) {
      this.status = {
        portStatus: 'missing_port_file',
        port: null,
        portFile: portInfo.portFile,
        connectedWindows: 0,
        targets: [],
        lastSyncAt: Date.now(),
        lastError: '',
      };
      return this.status;
    }

    const negTs = this.negativePortCache.get(portInfo.port) || 0;
    if (negTs > 0 && Date.now() - negTs < 15_000 && overrideDelimiter === undefined && overrideEnabled === undefined) {
      this.status = {
        ...this.status,
        portStatus: 'unreachable_cached',
        port: portInfo.port,
        portFile: portInfo.portFile,
        connectedWindows: 0,
        targets: [],
        lastSyncAt: Date.now(),
      };
      return this.status;
    }

    try {
      const ver = await fetchJsonWithTimeout(`http://127.0.0.1:${portInfo.port}/json/version`, 800);
      const ua = `${ver?.['User-Agent'] || ''} ${ver?.Browser || ''}`;
      if (!/Antigravity|Electron/i.test(ua)) {
        this.negativePortCache.set(portInfo.port, Date.now());
        this.status = {
          portStatus: 'not_antigravity',
          port: portInfo.port,
          portFile: portInfo.portFile,
          connectedWindows: 0,
          targets: [],
          lastSyncAt: Date.now(),
          lastError: `Unexpected browser UA: ${ua.slice(0, 80)}`,
        };
        return this.status;
      }
      this.negativePortCache.delete(portInfo.port);
    } catch (err) {
      this.negativePortCache.set(portInfo.port, Date.now());
      this.status = {
        portStatus: 'unreachable',
        port: portInfo.port,
        portFile: portInfo.portFile,
        connectedWindows: 0,
        targets: [],
        lastSyncAt: Date.now(),
        lastError: err?.message || 'Port probe timeout',
      };
      return this.status;
    }

    try {
      const rawTargets = await fetchJsonWithTimeout(
        `http://127.0.0.1:${portInfo.port}/json/list`,
        1000
      );
      const candidates = Array.isArray(rawTargets)
        ? rawTargets.filter(isEligibleChatTarget)
        : [];
      const script = buildClientCleanerScript(delimiter, enabled);
      const activeTargets = [];

      await Promise.all(
        candidates.map(async (target) => {
          try {
            const evalRes = await evaluateOverCdpWebSocket(
              target.webSocketDebuggerUrl,
              script,
              1500
            );
            if (evalRes && evalRes.skipped === 'self_panel') {
              return;
            }
            activeTargets.push({
              id: target.id || '',
              type: target.type || 'page',
              title: String(target.title || 'Antigravity Window').slice(0, 80),
            });
          } catch {
            // 忽略单个正在销毁或切换的目标页
          }
        })
      );

      this.status = {
        portStatus: enabled ? 'active' : 'paused',
        port: portInfo.port,
        portFile: portInfo.portFile,
        connectedWindows: activeTargets.length,
        targets: activeTargets,
        lastSyncAt: Date.now(),
        lastError: '',
      };
      return this.status;
    } catch (err) {
      this.status = {
        portStatus: 'list_error',
        port: portInfo.port,
        portFile: portInfo.portFile,
        connectedWindows: 0,
        targets: [],
        lastSyncAt: Date.now(),
        lastError: err?.message || 'Failed to enumerate CDP targets',
      };
      return this.status;
    }
  }
}
