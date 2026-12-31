import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assemblePromptPayload,
  computeConfigHash,
  loadSessions,
  saveSessions,
} from './core_state.mjs';
import { loadEffectiveState } from './session_scope.mjs';

function emitEmptyAndExit() {
  process.stdout.write('{}\n');
  process.exit(0);
}

export function evaluatePreInvocation(input, env = process.env) {
  if (!input || typeof input !== 'object') {
    return { output: {} };
  }
  // 单轮对话内仅在用户刚发消息时 (invocationNum === 0) 执行比对与注入，工具返回后一律跳过
  if (Number(input.invocationNum || 0) !== 0) {
    return { output: {} };
  }

  const convId = String(input.conversationId || 'default').trim() || 'default';
  const sessions = loadSessions(env);
  const prev = sessions[convId] || null;
  const isFreshConversation =
    !prev &&
    (input.initialNumSteps === undefined ||
      input.initialNumSteps === null ||
      Number(input.initialNumSteps) <= 3);
  const state = loadEffectiveState(convId, env, {
    claimPendingNewConv: isFreshConversation,
  });
  const hash = computeConfigHash(state, env);

  // 纯开发态新会话且未开插桩：零写入、零注入、零打扰
  if (!prev && state.profile === 'tech' && state.spacerMode === 0) {
    return { output: {} };
  }

  // 会话指纹未变化：跳过重复注入，保护上下文缓存
  if (prev && prev.hash === hash) {
    return { output: {} };
  }

  const payload = assemblePromptPayload(state, { prevSession: prev }, env);

  // 若切回 tech + spacer 0 且既无需恢复角色也无需撤销插桩，仅同步指纹不注入空消息
  if (!payload.systemText && !payload.userAnchorText) {
    sessions[convId] = {
      hash,
      profile: state.profile,
      spacerMode: state.spacerMode,
      delimiter: state.delimiter,
      updatedAt: Date.now(),
    };
    saveSessions(sessions, 200, env);
    return { output: {} };
  }

  const injectSteps = [];
  if (payload.systemText) {
    const sysInner = {
      systemMessage: payload.systemText,
    };
    if (state.showInlineBadge) {
      sysInner.metadata = {
        user_markdown: `\uD83C\uDFAD **RP Studio** \u00B7 \`${payload.badgeText}\``,
      };
    }
    injectSteps.push({ systemMessage: sysInner });
  }

  if (payload.userAnchorText && state.profile !== 'tech' && state.anchorRole === 'user') {
    injectSteps.push({ userMessage: payload.userAnchorText });
  }

  sessions[convId] = {
    hash,
    profile: state.profile,
    spacerMode: state.spacerMode,
    delimiter: state.delimiter,
    updatedAt: Date.now(),
  };
  saveSessions(sessions, 200, env);

  if (injectSteps.length === 0) {
    return { output: {} };
  }
  return { output: { injectSteps } };
}

function main() {
  try {
    const rawStdin = readFileSync(0, 'utf8').trim();
    if (!rawStdin) {
      emitEmptyAndExit();
    }
    const input = JSON.parse(rawStdin);
    const { output } = evaluatePreInvocation(input, process.env);
    process.stdout.write(`${JSON.stringify(output)}\n`);
    process.exit(0);
  } catch {
    emitEmptyAndExit();
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
