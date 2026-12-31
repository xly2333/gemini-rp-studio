/**
 * 桌面端主代理新对话一键导航器 (CDP SPA Router Launcher)。
 *
 * 背景：Antigravity 2.43.1 (stable) 桌面端前端将 agentScriptsFeature.showSelector 设为 false，
 * 隐藏了输入框 "+" 菜单中的智能体子菜单；但其新建对话路由 ("/") 原生支持 ?customSubagent=<name>
 * 参数并由内置 TanStack BrowserHistory 监听 pushState 无刷新切换、挂载 selected-agent-chip。
 *
 * v1.5.0：支持内置 rp-pure / rp-worldbook / main 及所有托管在 ~/.gemini/config/agents/*.md 的自定义主代理。
 */

import { AGENT_NAME_RE, getLaunchableAgentsMap } from '../../scripts/agent_factory.mjs';
import {
  evaluateOverCdpWebSocket,
  fetchJsonWithTimeout,
  readActivePortInfo,
} from './cdp_cleaner.mjs';

export const VALID_LAUNCH_AGENTS = ['rp-pure', 'rp-worldbook', 'main'];

export function isValidLaunchAgentName(agentName, allowedNames = null) {
  const clean = String(agentName || '').trim().toLowerCase();
  if (!clean) return false;
  if (clean === 'main') return true;
  if (!AGENT_NAME_RE.test(clean)) return false;
  if (allowedNames instanceof Set) return allowedNames.has(clean);
  if (Array.isArray(allowedNames)) return allowedNames.includes(clean);
  return true;
}

export function isMainDesktopWindowTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//i.test(url)) return false;
  if (String(target.title || '').trim() === 'RP Studio') return false;
  return true;
}

export function buildAgentNavigationScript(agentName) {
  const clean = String(agentName || '').trim().toLowerCase();
  if (!isValidLaunchAgentName(clean)) {
    throw new Error(`无效的主代理名称: ${agentName}`);
  }
  const fn = async function navigateToAgentNewChat(win, targetAgent) {
    const doc = win && win.document;
    if (!win || !win.location || !win.history || !doc) {
      return { ok: false, error: 'no_window_history' };
    }
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const safeReplace = (url) => {
      try {
        win.history.replaceState(win.history.state, '', url);
        return true;
      } catch {
        return false;
      }
    };
    const safePush = (url) => {
      try {
        win.history.pushState(win.history.state, '', url);
        return true;
      } catch {
        return false;
      }
    };

    let curPathname = String(win.location.pathname || '/');
    let params;
    try {
      const curUrl = new URL(String(win.location.href || 'http://127.0.0.1/'), 'http://127.0.0.1');
      curPathname = curUrl.pathname || '/';
      params = new URLSearchParams(curUrl.search);
    } catch {
      params = new URLSearchParams(String(win.location.search || ''));
    }

    const prevSubagent = params.get('customSubagent');
    const keep = new URLSearchParams(params);
    keep.delete('customSubagent');

    // 若已在首页且 URL 已带同名 customSubagent，先清一次参数使宿主 ewe useRef 重置
    if (curPathname === '/' && prevSubagent === targetAgent) {
      const clearQs = keep.toString();
      safeReplace(clearQs ? `/?${clearQs}` : '/');
      await wait(45);
    }

    const nextParams = new URLSearchParams(keep);
    nextParams.set('customSubagent', targetAgent);
    if (!safePush(`/?${nextParams.toString()}`)) {
      return { ok: false, error: 'push_state_failed' };
    }

    const deadline = Date.now() + 950;
    let chipText = '';
    let settled = false;
    while (Date.now() < deadline) {
      const chip = doc.querySelector('[data-testid="selected-agent-chip"]');
      chipText = chip ? String(chip.textContent || '').trim() : '';
      if (targetAgent === 'main' && !chip) {
        settled = true;
        break;
      }
      if (targetAgent !== 'main' && chipText.toLowerCase().includes(targetAgent)) {
        settled = true;
        break;
      }
      await wait(45);
    }

    // 恢复默认 main 且确认芯片已卸载后，延迟一拍清理 URL 上的 customSubagent=main
    if (targetAgent === 'main' && settled) {
      await wait(40);
      const cleanQs = keep.toString();
      safeReplace(cleanQs ? `/?${cleanQs}` : '/');
    }

    return {
      ok: true,
      settled,
      targetAgent,
      pathname: String(win.location.pathname || '/'),
      activeChip: chipText,
    };
  };

  return `(${fn.toString()})(globalThis, ${JSON.stringify(clean)})`;
}

export async function launchAgentInDesktopWindow(agentName, env = process.env) {
  const clean = String(agentName || '').trim().toLowerCase();
  const launchableMap = getLaunchableAgentsMap(env);
  if (!launchableMap.has(clean)) {
    const names = Array.from(launchableMap.keys()).join(' | ');
    throw new Error(`未找到目标主代理 "${agentName}"（当前可用: ${names}）`);
  }

  const portInfo = readActivePortInfo(env);
  if (!portInfo.found || !portInfo.port) {
    return {
      ok: false,
      reason: 'missing_port',
      error: `未检测到本地 CDP 调试端口，请先开启快捷方式调试参数并重启客户端（或终端运行 agy --agent ${clean}）`,
    };
  }

  let targets = [];
  try {
    targets = await fetchJsonWithTimeout(`http://127.0.0.1:${portInfo.port}/json/list`, 1000);
  } catch (err) {
    return {
      ok: false,
      reason: 'port_unreachable',
      error: `本地 CDP 端口 :${portInfo.port} 无响应 (${err?.message || 'timeout'})`,
    };
  }

  const mainWin = Array.isArray(targets) ? targets.find(isMainDesktopWindowTarget) : null;
  if (!mainWin) {
    return {
      ok: false,
      reason: 'no_main_window',
      error: '未找到打开的 Antigravity 桌面主窗口视图',
    };
  }

  const expr = buildAgentNavigationScript(clean);
  const navRes = await evaluateOverCdpWebSocket(mainWin.webSocketDebuggerUrl, expr, 2500, true);
  if (!navRes || typeof navRes !== 'object' || navRes.ok !== true) {
    return {
      ok: false,
      reason: 'eval_failed',
      error: (navRes && navRes.error) || '桌面端路由跳转执行失败',
    };
  }
  return {
    ...navRes,
    agentMeta: launchableMap.get(clean),
  };
}
