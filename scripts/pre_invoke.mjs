import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assemblePromptPayload,
  computeConfigHash,
  isCodeWorkspace,
  loadSessions,
  sanitizeConvId,
  updateSessionRecord,
} from './core_state.mjs';
import { resolveActiveLoreText } from './lore_and_presets.mjs';
import {
  getDetectedModel,
  loadEffectiveState,
  loadEffectiveStateWithMeta,
  normalizeModelFamily,
  recordDetectedModel,
} from './session_scope.mjs';

function emitEmptyAndExit() {
  process.stdout.write('{}\n');
  process.exit(0);
}

function isValidFreshInitialSteps(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && Number.isInteger(raw) && raw >= 0 && raw <= 3;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isFinite(n) && Number.isInteger(n) && n >= 0 && n <= 3;
  }
  return false;
}

export function evaluatePreInvocation(input, env = process.env) {
  if (!input || typeof input !== 'object') {
    return { output: {} };
  }
  if (Number(input.invocationNum || 0) !== 0) {
    return { output: {} };
  }

  const convId = sanitizeConvId(input.conversationId, 'default');
  const sessions = loadSessions(env);
  const prev = sessions[convId] || null;
  const isFreshConversation = !prev && isValidFreshInitialSteps(input.initialNumSteps);

  const peekState = loadEffectiveState(convId, env, {
    claimPendingNewConv: false,
  });
  const inCodeRepo = isCodeWorkspace(input.workspacePaths);
  const peekShielded = Boolean(peekState.codeRepoGuard) && inCodeRepo;

  let rawState = peekState;
  let claimedPending = false;
  if (!peekShielded && isFreshConversation) {
    const claimed = loadEffectiveStateWithMeta(convId, env, {
      claimPendingNewConv: true,
    });
    rawState = claimed.state;
    claimedPending = Boolean(claimed.claimedPending);
  }

  const shieldedByCodeRepo = peekShielded || (Boolean(rawState.codeRepoGuard) && inCodeRepo);
  const state = shieldedByCodeRepo
    ? { ...rawState, profile: 'tech', spacerMode: 0 }
    : rawState;

  const stdinModel = String(input.modelName || '').trim();
  const explicitFamily = normalizeModelFamily(stdinModel);
  if (explicitFamily && convId !== 'default') {
    recordDetectedModel(convId, explicitFamily, env);
  }
  const modelHint =
    explicitFamily ||
    (stdinModel && stdinModel.toLowerCase() !== 'auto' ? stdinModel : getDetectedModel(convId, env));

  const loreText = shieldedByCodeRepo
    ? ''
    : resolveActiveLoreText(convId, state, prev, env, {
        claimPendingNewConv: claimedPending,
      });

  if (!prev && state.profile === 'tech' && state.spacerMode === 0) {
    return { output: {} };
  }

  const hash = computeConfigHash(state, env, { loreText, modelHint });

  if (prev && prev.hash === hash) {
    return { output: {} };
  }

  const payload = assemblePromptPayload(
    state,
    { prevSession: prev, loreText, modelHint },
    env
  );
  const nextRecord = {
    hash,
    profile: state.profile,
    spacerMode: state.spacerMode,
    delimiter: state.delimiter,
    forceReanchorSeq: state.forceReanchorSeq,
    activeLoreText: loreText,
    effectiveProse: payload.effectiveProse,
    updatedAt: Date.now(),
  };

  if (!payload.systemText && !payload.userAnchorText) {
    updateSessionRecord(convId, nextRecord, 200, env);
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

  updateSessionRecord(convId, nextRecord, 200, env);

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

function normalizeEntryPath(filePath) {
  const resolved = path.resolve(filePath);
  let real = resolved;
  try {
    real = realpathSync(resolved);
  } catch {}
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try {
    const selfPath = fileURLToPath(import.meta.url);
    return normalizeEntryPath(process.argv[1]) === normalizeEntryPath(selfPath);
  } catch {
    const argvHref = pathToFileURL(path.resolve(process.argv[1])).href;
    return process.platform === 'win32'
      ? argvHref.toLowerCase() === import.meta.url.toLowerCase()
      : argvHref === import.meta.url;
  }
}

if (isDirectEntry()) {
  main();
}
