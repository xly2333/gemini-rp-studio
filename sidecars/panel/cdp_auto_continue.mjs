/**
 * AI 自挂载自动续跑队列消费者 (CDP Auto-Continue Worker)。
 * 检测到 aiAutoContinueEnabled === true 且队列存在未过期 ticket 时：
 * 1. 通过主窗口同源 GetCascadeTrajectory 确认目标会话处于 IDLE；
 * 2. 原子核销 ticket（防并发重发与循环超限）；
 * 3. 经主窗口同源 window.fetch 发送极短续跑指令（自动经过 wrappedFetch 生效最新换核/热挂载）。
 * 全局 fail-open，绝不阻塞主 CDP 同步循环。
 */

import { consumeAutoContinue, loadSessionMounts } from '../../scripts/session_mounts.mjs';

function buildCheckIdleScript(cascadeId) {
  const safeId = JSON.stringify(String(cascadeId || ''));
  return `(async () => {
    const cid = ${safeId};
    const csrf = String(window.__APP_CONFIG__?.csrfToken || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (csrf) headers['x-codeium-csrf-token'] = csrf;
    try {
      const r = await fetch('/exa.language_server_pb.LanguageServerService/GetCascadeTrajectory', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ cascadeId: cid }),
      });
      if (!r.ok) return { ok: false, idle: false, status: 'http_' + r.status };
      const d = await r.json();
      const st = String(d?.status || '');
      return { ok: true, idle: st === 'CASCADE_RUN_STATUS_IDLE' || st.endsWith('_IDLE'), status: st };
    } catch (e) {
      return { ok: false, idle: false, status: String(e?.message || e) };
    }
  })()`;
}

export function buildSendContinueScript(cascadeId, promptText, ticketId = '') {
  const safeId = JSON.stringify(String(cascadeId || ''));
  const safePrompt = JSON.stringify(String(promptText || ''));
  const safeTicket = JSON.stringify(String(ticketId || ''));
  return `(async () => {
    const cid = ${safeId};
    const text = ${safePrompt};
    const tid = ${safeTicket};
    const tMap = (window.__rpStudioAutoContinueTickets ||= new Map());
    if (tid) {
      const prevSt = tMap.get(tid);
      if (prevSt === 'done') return { ok: true, deduplicated: true, status: 200 };
      if (prevSt === 'inflight') return { ok: false, inflight: true, status: 0 };
      tMap.delete(tid);
      tMap.set(tid, 'inflight');
      while (tMap.size > 64) {
        const old = tMap.keys().next().value;
        if (old === undefined) break;
        tMap.delete(old);
      }
    }
    const csrf = String(window.__APP_CONFIG__?.csrfToken || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (csrf) headers['x-codeium-csrf-token'] = csrf;
    const swapApi = window.__rpStudioDefaultSwap;
    const pctx = swapApi?.getLastPlannerContext?.(cid) || null;
    const planModel = pctx?.planModel || swapApi?.getLastPlanModel?.(cid) || 'MODEL_PLACEHOLDER_M535';
    const plannerConfig = { planModel };
    if (pctx?.planExecuteConfig && typeof pctx.planExecuteConfig === 'object') {
      plannerConfig.planExecuteConfig = pctx.planExecuteConfig;
    }
    const reqBody = {
      cascadeId: cid,
      items: [{ text }],
      cascadeConfig: { plannerConfig },
    };
    if (pctx?.planExecute) {
      reqBody.customAgentSpec = { builtinAgent: { defaultAgent: { planExecute: true } } };
    }
    try {
      const r = await fetch('/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(reqBody),
      });
      if (!r.ok) {
        if (tid) tMap.delete(tid);
        return { ok: false, status: r.status };
      }
      let d = null;
      try { d = await r.json(); } catch {}
      const bizOk = !(d && (d.error || d.code));
      if (tid) {
        if (bizOk) tMap.set(tid, 'done');
        else tMap.delete(tid);
      }
      return { ok: bizOk, status: r.status };
    } catch (e) {
      if (tid) tMap.delete(tid);
      return { ok: false, status: 0, error: String(e?.message || e) };
    }
  })()`;
}

const inFlightConvs = new Set();

function matchesConversationTarget(urlStr, convId) {
  const cid = String(convId || '').trim().toLowerCase();
  if (!cid || !urlStr) return false;
  try {
    const u = new URL(String(urlStr));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = String(u.hostname || '').toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
    const p = String(u.pathname || '').toLowerCase();
    const prefix = `/c/${cid}`;
    return p === prefix || p.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}

export async function processAutoContinueQueue({
  candidates = [],
  env = process.env,
  evaluateOverCdpWebSocket,
} = {}) {
  if (typeof evaluateOverCdpWebSocket !== 'function') return { processed: 0, skipped: 'no_eval' };
  const list = Array.isArray(candidates) ? candidates : [];
  if (list.length === 0) return { processed: 0, skipped: 'no_windows' };

  const store = loadSessionMounts(env);
  if (!store.aiAutoContinueEnabled) return { processed: 0, skipped: 'disabled' };
  const entries = Object.entries(store.autoContinueQueue || {});
  if (entries.length === 0) return { processed: 0, skipped: 'empty' };

  let processed = 0;
  for (const [convId, ticket] of entries) {
    if (!convId || !ticket?.ticketId || !ticket?.prompt) continue;
    if (inFlightConvs.has(convId)) continue;
    const target = list.find((t) => matchesConversationTarget(t.url, convId));
    if (!target?.webSocketDebuggerUrl) continue;

    inFlightConvs.add(convId);
    try {
      const probe = await evaluateOverCdpWebSocket(
        target.webSocketDebuggerUrl,
        buildCheckIdleScript(convId),
        1800,
        true
      );
      if (!probe?.ok || !probe.idle) continue;

      const sent = await evaluateOverCdpWebSocket(
        target.webSocketDebuggerUrl,
        buildSendContinueScript(convId, ticket.prompt, ticket.ticketId),
        9000,
        true
      );
      if (sent?.ok) {
        consumeAutoContinue(convId, ticket.ticketId, env);
        processed += 1;
      }
    } catch {
      // fail-open：单次续跑失败保留 ticket 待下次重试或 TTL 自然过期
    } finally {
      inFlightConvs.delete(convId);
    }
  }
  return { processed, skipped: '' };
}
