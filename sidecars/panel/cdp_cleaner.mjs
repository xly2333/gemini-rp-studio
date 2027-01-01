import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { sanitizeDelimiter } from '../../scripts/core_state.mjs';
import { DOM_CLEANER_VERSION, installDomCleanerInWindow } from './dom_cleaner.mjs';
import {
  DOM_DECORATOR_VERSION,
  buildClientDecoratorScript,
  installDomDecoratorInWindow,
} from './dom_decorator.mjs';

export {
  DOM_CLEANER_VERSION,
  DOM_DECORATOR_VERSION,
  buildClientDecoratorScript,
  installDomCleanerInWindow,
  installDomDecoratorInWindow,
};

export function buildClientCleanerScript(
  delimiter = '@@',
  enabled = true,
  extraDelimiters = []
) {
  const safeDelim = sanitizeDelimiter(delimiter, '@@');
  const safeExtras = Array.isArray(extraDelimiters)
    ? extraDelimiters
        .map((d) => sanitizeDelimiter(d, ''))
        .filter((d) => Boolean(d) && d !== safeDelim)
    : [];
  return `(${installDomCleanerInWindow.toString()})(globalThis, ${JSON.stringify(safeDelim)}, ${Boolean(enabled)}, ${JSON.stringify(safeExtras)});`;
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
          } else if (msg.result?.exceptionDetails) {
            const ex = msg.result.exceptionDetails;
            finish(
              new Error(
                ex.exception?.description || ex.text || 'Runtime.evaluate uncaught exception'
              )
            );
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
  const url = String(target.url || '').trim().toLowerCase();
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
  constructor({ getState, getExtraDelimiters = null, pollIntervalMs = 3000 } = {}) {
    this.getState = getState;
    this.getExtraDelimiters = getExtraDelimiters;
    this.pollIntervalMs = pollIntervalMs;
    this.timer = null;
    this.syncInFlight = null;
    this.pendingOverride = null;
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
    void this.syncNow().catch(() => {});
    this.timer = setInterval(() => {
      void this.syncNow().catch(() => {});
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

  async syncNow(overrideDelimiter, overrideEnabled, overrideDecoratorEnabled, { force = false } = {}) {
    const hasOverride =
      overrideDelimiter !== undefined ||
      overrideEnabled !== undefined ||
      overrideDecoratorEnabled !== undefined;
    if (this.syncInFlight) {
      if (hasOverride || force) {
        this.pendingOverride = {
          delimiter:
            overrideDelimiter !== undefined
              ? overrideDelimiter
              : this.pendingOverride?.delimiter,
          enabled:
            overrideEnabled !== undefined
              ? overrideEnabled
              : this.pendingOverride?.enabled,
          decoratorEnabled:
            overrideDecoratorEnabled !== undefined
              ? overrideDecoratorEnabled
              : this.pendingOverride?.decoratorEnabled,
          force: Boolean(force || this.pendingOverride?.force),
        };
      }
      return this.syncInFlight;
    }
    this.syncInFlight = (async () => {
      let nextDelim = overrideDelimiter;
      let nextEnabled = overrideEnabled;
      let nextDecorator = overrideDecoratorEnabled;
      let nextForce = Boolean(force);
      let result = null;
      while (true) {
        result = await this._runSync(nextDelim, nextEnabled, nextDecorator, nextForce);
        if (!this.pendingOverride) break;
        const pending = this.pendingOverride;
        this.pendingOverride = null;
        nextDelim = pending.delimiter;
        nextEnabled = pending.enabled;
        nextDecorator = pending.decoratorEnabled;
        nextForce = Boolean(pending.force);
      }
      return result;
    })().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  async _runSync(overrideDelimiter, overrideEnabled, overrideDecoratorEnabled, force = false) {
    const currentState = typeof this.getState === 'function' ? this.getState() : {};
    const delimiter = sanitizeDelimiter(
      overrideDelimiter !== undefined ? overrideDelimiter : currentState.delimiter,
      '@@'
    );
    const enabled =
      overrideEnabled !== undefined
        ? Boolean(overrideEnabled)
        : Boolean(currentState.cdpCleanerEnabled ?? true);
    const decoratorEnabled =
      overrideDecoratorEnabled !== undefined
        ? Boolean(overrideDecoratorEnabled)
        : Boolean(currentState.uiDecoratorEnabled ?? true);
    const extraDelims =
      typeof this.getExtraDelimiters === 'function' ? this.getExtraDelimiters() : [];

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
    if (
      !force &&
      negTs > 0 &&
      Date.now() - negTs < 15_000 &&
      overrideDelimiter === undefined &&
      overrideEnabled === undefined &&
      overrideDecoratorEnabled === undefined
    ) {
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
      const cleanerCall = buildClientCleanerScript(delimiter, enabled, extraDelims);
      const decoratorCall = buildClientDecoratorScript(decoratorEnabled);
      const script = `(() => { const c = ${cleanerCall}; const d = ${decoratorCall}; return c && c.skipped ? c : { cleaner: c, decorator: d }; })()`;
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
