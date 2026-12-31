import {
  MODULE_KEYS,
  VALID_ANCHOR_ROLES,
  VALID_POVS,
  assemblePromptPayload,
  getStatePaths,
  isValidDelimiter,
  normalizeProfileInput,
} from './core_state.mjs';
import {
  VALID_SCOPE_MODES,
  getScopeInfo,
  loadEffectiveState,
  saveEffectiveState,
  setScopeMode,
} from './session_scope.mjs';

const BRAIN_UUID_RE =
  /[\\/]brain[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[\\/]|$)/i;

const MODULE_ALIASES = {
  pacing: 'pacingAutonomy',
  pacingautonomy: 'pacingAutonomy',
  omni: 'omniPhysics',
  physics: 'omniPhysics',
  omniphysics: 'omniPhysics',
  prose: 'proseDedup',
  dedup: 'proseDedup',
  prosededup: 'proseDedup',
  soft: 'softMetaphor',
  metaphor: 'softMetaphor',
  softmetaphor: 'softMetaphor',
  header: 'headerBar',
  headerbar: 'headerBar',
  cot: 'preflightCot',
  preflight: 'preflightCot',
  preflightcot: 'preflightCot',
};

const ROOT_BOOL_ALIASES = {
  badge: 'showInlineBadge',
  showinlinebadge: 'showInlineBadge',
  cdp: 'cdpCleanerEnabled',
  cdpcleanerenabled: 'cdpCleanerEnabled',
  automitigate: 'autoMitigate',
  mitigate: 'autoMitigate',
  radar: 'autoMitigate',
};

function parseBoolArg(raw, currentVal) {
  if (raw === undefined || raw === null || raw === '') return !currentVal;
  const v = String(raw).trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(v)) return true;
  if (['off', 'false', '0', 'no', 'disable', 'disabled'].includes(v)) return false;
  if (v === 'toggle') return !currentVal;
  throw new Error(`Invalid toggle value "${raw}" (expected on|off)`);
}

function extractCliOptions(rawArgs) {
  let asJson = false;
  let forceGlobal = false;
  let explicitConv = false;
  let convId = '';
  const positional = [];

  for (let i = 0; i < rawArgs.length; i += 1) {
    const a = rawArgs[i];
    if (a === '--json') {
      asJson = true;
    } else if (a === '--global') {
      forceGlobal = true;
    } else if (a === '--new-chat') {
      explicitConv = true;
      convId = '';
    } else if (a === '--conv' || a === '-c') {
      explicitConv = true;
      convId = String(rawArgs[i + 1] || '').trim();
      i += 1;
    } else if (a.startsWith('--conv=')) {
      explicitConv = true;
      convId = a.slice('--conv='.length).trim();
    } else {
      positional.push(a);
    }
  }

  if (!explicitConv && !forceGlobal) {
    const envConv = String(
      process.env.RP_STUDIO_CONV_ID || process.env.ANTIGRAVITY_CONVERSATION_ID || ''
    ).trim();
    if (envConv) {
      convId = envConv;
    } else {
      const m = BRAIN_UUID_RE.exec(process.cwd());
      if (m) convId = m[1];
    }
  }

  return { asJson, forceGlobal, convId, args: positional };
}

function formatSummary(state, convId = '', forceGlobal = false, asJson = false) {
  const payload = assemblePromptPayload(state);
  const paths = getStatePaths();
  const scopeInfo = getScopeInfo(convId);
  const enabledModules = MODULE_KEYS.filter((k) => state.modules[k]);
  const targetLabel =
    forceGlobal || scopeInfo.scopeMode === 'global'
      ? 'global (all-chats)'
      : scopeInfo.conversationId
        ? `session:${scopeInfo.conversationId.slice(0, 8)}`
        : 'session:next-new-chat';

  if (asJson) {
    return JSON.stringify(
      {
        scopeMode: scopeInfo.scopeMode,
        target: targetLabel,
        conversationId: scopeInfo.conversationId,
        profile: state.profile,
        spacerMode: state.spacerMode,
        delimiter: state.delimiter,
        pov: state.pov,
        anchorRole: state.anchorRole,
        showInlineBadge: state.showInlineBadge,
        cdpCleanerEnabled: state.cdpCleanerEnabled,
        autoMitigate: state.autoMitigate,
        forceReanchorSeq: state.forceReanchorSeq,
        enabledModules,
        activeModulesInProfile: payload.activeModules,
        estimatedTokens: payload.estimatedTokens,
        stateFile: paths.stateFile,
      },
      null,
      2
    );
  }
  const modLabel =
    payload.activeModules.length > 0 ? payload.activeModules.join(', ') : 'none';
  return [
    `[RP Studio] target=${targetLabel} | profile=${state.profile} | spacer=${state.spacerMode} (${state.delimiter}) | pov=${state.pov} | anchor=${state.anchorRole} | ~${payload.estimatedTokens} tokens`,
    `  active_modules: ${modLabel} | softMetaphor=${state.modules.softMetaphor ? 'on' : 'off'} | autoMitigate=${state.autoMitigate ? 'on' : 'off'} | reanchor_seq=${state.forceReanchorSeq}`,
    `  data_dir: ${paths.dataDir}`,
  ].join('\n');
}

function main() {
  const { asJson, forceGlobal, convId, args } = extractCliOptions(process.argv.slice(2));
  const cmd = (args[0] || 'status').toLowerCase();
  const saveOpts = { forceGlobal };

  try {
    if (cmd === 'status') {
      const state = loadEffectiveState(convId);
      console.log(formatSummary(state, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'scope') {
      const mode = String(args[1] || '').trim().toLowerCase();
      if (!VALID_SCOPE_MODES.includes(mode)) {
        throw new Error(`Usage: node ./scripts/ctl.mjs scope <${VALID_SCOPE_MODES.join('|')}>`);
      }
      const next = setScopeMode(mode, convId);
      console.log(formatSummary(next, convId, mode === 'global', asJson));
      return;
    }

    if (cmd === 'profile' || cmd === 'mode') {
      const nextProfile = normalizeProfileInput(args[1]);
      if (!nextProfile) {
        throw new Error('Usage: node ./scripts/ctl.mjs profile <tech|rp_lite|rp_full>');
      }
      const next = saveEffectiveState(convId, { profile: nextProfile }, process.env, saveOpts);
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'spacer') {
      const level = Number(args[1]);
      if (![0, 1, 2, 3].includes(level)) {
        throw new Error('Usage: node ./scripts/ctl.mjs spacer <0|1|2|3> [delimiter]');
      }
      const patch = { spacerMode: level };
      if (args[2] !== undefined) {
        if (!isValidDelimiter(args[2])) {
          throw new Error(
            `Invalid delimiter "${args[2]}": use 1-6 punctuation symbols (e.g. @@, %%, ~~) without spaces or letters.`
          );
        }
        patch.delimiter = String(args[2]).trim();
      }
      const next = saveEffectiveState(convId, patch, process.env, saveOpts);
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'toggle') {
      const keyRaw = String(args[1] || '').trim().toLowerCase();
      if (!keyRaw) {
        throw new Error(
          `Usage: node ./scripts/ctl.mjs toggle <${MODULE_KEYS.join('|')}> [on|off]`
        );
      }
      const current = loadEffectiveState(convId);
      if (ROOT_BOOL_ALIASES[keyRaw]) {
        const rootKey = ROOT_BOOL_ALIASES[keyRaw];
        const nextVal = parseBoolArg(args[2], current[rootKey]);
        const next = saveEffectiveState(convId, { [rootKey]: nextVal }, process.env, saveOpts);
        console.log(formatSummary(next, convId, forceGlobal, asJson));
        return;
      }
      const modKey = MODULE_ALIASES[keyRaw];
      if (!modKey) {
        throw new Error(
          `Unknown module "${args[1]}". Valid modules: ${MODULE_KEYS.join(', ')}`
        );
      }
      const nextVal = parseBoolArg(args[2], current.modules[modKey]);
      const next = saveEffectiveState(
        convId,
        { modules: { [modKey]: nextVal } },
        process.env,
        saveOpts
      );
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'pov') {
      const pov = String(args[1] || '').trim().toLowerCase();
      if (!VALID_POVS.includes(pov)) {
        throw new Error(`Usage: node ./scripts/ctl.mjs pov <${VALID_POVS.join('|')}>`);
      }
      const next = saveEffectiveState(convId, { pov }, process.env, saveOpts);
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'anchor') {
      const anchorRole = String(args[1] || '').trim().toLowerCase();
      if (!VALID_ANCHOR_ROLES.includes(anchorRole)) {
        throw new Error(
          `Usage: node ./scripts/ctl.mjs anchor <${VALID_ANCHOR_ROLES.join('|')}>`
        );
      }
      const next = saveEffectiveState(convId, { anchorRole }, process.env, saveOpts);
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'reanchor') {
      const next = saveEffectiveState(
        convId,
        (curr) => ({
          ...curr,
          forceReanchorSeq: Number(curr.forceReanchorSeq || 0) + 1,
        }),
        process.env,
        saveOpts
      );
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    throw new Error(
      `Unknown command "${cmd}". Available commands: status, scope, profile, spacer, toggle, pov, anchor, reanchor`
    );
  } catch (err) {
    console.error(`[RP Studio Error] ${err.message}`);
    process.exit(1);
  }
}

main();
