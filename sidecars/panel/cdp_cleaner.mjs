import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { sanitizeDelimiter } from '../../scripts/core_state.mjs';
import { DOM_CLEANER_VERSION, installDomCleanerInWindow } from './dom_cleaner.mjs';
import {
  AGENT_BRIDGE_VERSION,
  buildClientAgentBridgeScript,
  installAgentBridgeInWindow,
} from './cdp_agent_bridge.mjs';
import {
  DEFAULT_SWAP_VERSION,
  buildClientDefaultSwapScript,
  installDefaultSwapInWindow,
} from './cdp_default_swap.mjs';
import {
  TOPBAR_CAPSULE_VERSION,
  buildClientTopbarCapsuleScript,
  installTopbarCapsuleInWindow,
} from './cdp_topbar_capsule.mjs';
import { processAutoContinueQueue } from './cdp_auto_continue.mjs';
import {
  DOM_DECORATOR_VERSION,
  buildClientDecoratorScript,
  installDomDecoratorInWindow,
} from './dom_decorator.mjs';

export {
  AGENT_BRIDGE_VERSION,
  DEFAULT_SWAP_VERSION,
  DOM_CLEANER_VERSION,
  DOM_DECORATOR_VERSION,
  TOPBAR_CAPSULE_VERSION,
  buildClientAgentBridgeScript,
  buildClientDecoratorScript,
  buildClientDefaultSwapScript,
  buildClientTopbarCapsuleScript,
  installAgentBridgeInWindow,
  installDefaultSwapInWindow,
  installDomCleanerInWindow,
  installDomDecoratorInWindow,
  installTopbarCapsuleInWindow,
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

function defaultSubStatus() {
  return {
    agentBridge: {
      enabled: true,
      connectedWindows: 0,
      patchedRequests: 0,
      lastAgent: '',
    },
    defaultSwap: {
      active: false,
      target: '',
      toolCount: 0,
      connectedWindows: 0,
      swappedStarts: 0,
      singleTurns: 0,
      orcTurns: 0,
      dynamicTurns: 0,
      legacyTurns: 0,
      slashPatches: 0,
      overrideConvCount: 0,
    },
  };
}

export class CdpCleanerDaemon {
  constructor({
    getState,
    getExtraDelimiters = null,
    getDefaultSwapProfile = null,
    getCapsuleConfig = null,
    onTargetObserved = null,
    pollIntervalMs = 3000,
  } = {}) {
    this.getState = getState;
    this.getExtraDelimiters = getExtraDelimiters;
    this.getDefaultSwapProfile = getDefaultSwapProfile;
    this.getCapsuleConfig = getCapsuleConfig;
    this.onTargetObserved = onTargetObserved;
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
      ...defaultSubStatus(),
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
    try {
      return structuredClone(this.status);
    } catch {
      return { ...this.status };
    }
  }

  _setNegativeCache(port) {
    if (!port) return;
    if (this.negativePortCache.size >= 64) {
      const oldest = this.negativePortCache.keys().next().value;
      if (oldest !== undefined) this.negativePortCache.delete(oldest);
    }
    this.negativePortCache.set(port, Date.now());
  }

  async syncNow(overrideDelimiter, overrideEnabled, overrideDecoratorEnabled, opts = {}) {
    const {
      force = false,
      agentBridgeEnabled = undefined,
      invalidateBridgeCache = false,
    } = opts && typeof opts === 'object' ? opts : {};
    const hasOverride =
      overrideDelimiter !== undefined ||
      overrideEnabled !== undefined ||
      overrideDecoratorEnabled !== undefined ||
      agentBridgeEnabled !== undefined ||
      Boolean(invalidateBridgeCache);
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
          agentBridgeEnabled:
            agentBridgeEnabled !== undefined
              ? agentBridgeEnabled
              : this.pendingOverride?.agentBridgeEnabled,
          invalidateBridgeCache: Boolean(
            invalidateBridgeCache || this.pendingOverride?.invalidateBridgeCache
          ),
          force: Boolean(force || this.pendingOverride?.force),
        };
      }
      return this.syncInFlight;
    }
    this.syncInFlight = (async () => {
      let nextDelim = overrideDelimiter;
      let nextEnabled = overrideEnabled;
      let nextDecorator = overrideDecoratorEnabled;
      let nextBridge = agentBridgeEnabled;
      let nextInvalidate = Boolean(invalidateBridgeCache);
      let nextForce = Boolean(force);
      let result = null;
      while (true) {
        result = await this._runSync(
          nextDelim,
          nextEnabled,
          nextDecorator,
          nextForce,
          nextBridge,
          nextInvalidate
        );
        if (!this.pendingOverride) break;
        const pending = this.pendingOverride;
        this.pendingOverride = null;
        nextDelim = pending.delimiter;
        nextEnabled = pending.enabled;
        nextDecorator = pending.decoratorEnabled;
        nextBridge = pending.agentBridgeEnabled;
        nextInvalidate = Boolean(pending.invalidateBridgeCache);
        nextForce = Boolean(pending.force);
      }
      return result;
    })().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  async _runSync(
    overrideDelimiter,
    overrideEnabled,
    overrideDecoratorEnabled,
    force = false,
    overrideBridgeEnabled = undefined,
    invalidateBridgeCache = false
  ) {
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
    const bridgeEnabled =
      overrideBridgeEnabled !== undefined
        ? Boolean(overrideBridgeEnabled)
        : Boolean(currentState.customAgentBridgeEnabled ?? true);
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
        ...defaultSubStatus(),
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
      overrideDecoratorEnabled === undefined &&
      overrideBridgeEnabled === undefined &&
      !invalidateBridgeCache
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
        this._setNegativeCache(portInfo.port);
        this.status = {
          portStatus: 'not_antigravity',
          port: portInfo.port,
          portFile: portInfo.portFile,
          connectedWindows: 0,
          targets: [],
          lastSyncAt: Date.now(),
          lastError: `Unexpected browser UA: ${ua.slice(0, 80)}`,
          ...defaultSubStatus(),
        };
        return this.status;
      }
      this.negativePortCache.delete(portInfo.port);
    } catch (err) {
      this._setNegativeCache(portInfo.port);
      this.status = {
        portStatus: 'unreachable',
        port: portInfo.port,
        portFile: portInfo.portFile,
        connectedWindows: 0,
        targets: [],
        lastSyncAt: Date.now(),
        lastError: err?.message || 'Port probe timeout',
        ...defaultSubStatus(),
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
      const bridgeCall = buildClientAgentBridgeScript(bridgeEnabled, {
        invalidateCache: Boolean(invalidateBridgeCache),
      });
      const swapProfile =
        typeof this.getDefaultSwapProfile === 'function' ? this.getDefaultSwapProfile() : null;
      const swapCall = buildClientDefaultSwapScript(swapProfile);
      const baseScript = `(() => { const c = ${cleanerCall}; if (c && c.skipped) return c; const d = ${decoratorCall}; const b = ${bridgeCall}; const s = ${swapCall};`;
      const defaultCapCfg = typeof this.getCapsuleConfig === 'function' ? this.getCapsuleConfig('', { explicitConv: true }) : null;
      const defaultCapCall = defaultCapCfg ? buildClientTopbarCapsuleScript(defaultCapCfg) : 'null';
      const urlConvRe = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
      const activeTargets = [];
      let patchedRequests = 0;
      let lastAgent = '';
      let swappedStarts = 0;
      let singleTurns = 0;
      let orcTurns = 0;
      let dynamicTurns = 0;
      let legacyTurns = 0;
      let slashPatches = 0;
      let overrideConvCount = 0;

      await Promise.all(
        candidates.map(async (target) => {
          try {
            const targetUrl = String(target.url || '');
            let targetOrigin = '';
            try { targetOrigin = new URL(targetUrl).origin; } catch {}
            const mCid = urlConvRe.exec(targetUrl);
            const tCid = mCid ? mCid[1] : '';
            if (typeof this.onTargetObserved === 'function') {
              try { this.onTargetObserved({ origin: targetOrigin, convId: tCid }); } catch {}
            }
            const capCall = tCid && typeof this.getCapsuleConfig === 'function'
              ? (() => { const cfg = this.getCapsuleConfig(tCid, { explicitConv: true }); return cfg ? buildClientTopbarCapsuleScript(cfg) : 'null'; })()
              : defaultCapCall;
            const script = `${baseScript} const k = ${capCall}; return { cleaner: c, decorator: d, bridge: b, swap: s, capsule: k }; })()`;
            const evalRes = await evaluateOverCdpWebSocket(
              target.webSocketDebuggerUrl,
              script,
              1500
            );
            if (evalRes && evalRes.skipped === 'self_panel') {
              return;
            }
            const st = evalRes?.bridge?.stats;
            if (st) {
              patchedRequests += Number(st.patchedRequests || 0);
              if (st.lastAgent) lastAgent = String(st.lastAgent);
            }
            const sw = evalRes?.swap?.stats;
            if (sw) {
              swappedStarts += Number(sw.swappedStarts || 0);
              singleTurns += Number(sw.singleTurns || 0);
              orcTurns += Number(sw.orcTurns || 0);
              dynamicTurns += Number(sw.dynamicTurns || 0);
              legacyTurns += Number(sw.legacyTurns || 0);
              slashPatches += Number(sw.slashPatches || 0);
              overrideConvCount = Math.max(overrideConvCount, Number(sw.overrideConvCount || 0));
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

      if (enabled && activeTargets.length > 0) {
        void processAutoContinueQueue({
          candidates,
          evaluateOverCdpWebSocket,
        }).catch(() => {});
      }

      const swapActiveTarget =
        swapProfile?.globalDefault?.target || swapProfile?.target || '';
      const swapActiveToolCount =
        swapProfile?.globalDefault?.toolCount ?? swapProfile?.toolCount ?? 0;
      const swapHasAny = Boolean(
        swapProfile &&
          (swapProfile.globalDefault ||
            swapProfile.pendingNewConv ||
            Object.keys(swapProfile.byConv || {}).length > 0 ||
            swapProfile.customAgentSpec)
      );

      this.status = {
        portStatus: enabled ? 'active' : 'paused',
        port: portInfo.port,
        portFile: portInfo.portFile,
        connectedWindows: activeTargets.length,
        targets: activeTargets,
        lastSyncAt: Date.now(),
        lastError: '',
        agentBridge: {
          enabled: bridgeEnabled,
          connectedWindows: activeTargets.length,
          patchedRequests,
          lastAgent,
        },
        defaultSwap: {
          active: Boolean(swapHasAny && activeTargets.length > 0),
          target: swapActiveTarget,
          toolCount: swapActiveToolCount,
          connectedWindows: activeTargets.length,
          swappedStarts,
          singleTurns,
          orcTurns,
          dynamicTurns,
          legacyTurns,
          slashPatches,
          overrideConvCount,
        },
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
        ...defaultSubStatus(),
      };
      return this.status;
    }
  }
}
