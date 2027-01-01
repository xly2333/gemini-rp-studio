import { readFileSync, writeFileSync } from 'node:fs';
import { applyLinkedProfileAfterLaunch } from '../sidecars/panel/agent_api.mjs';
import { launchAgentInDesktopWindow } from '../sidecars/panel/cdp_agent_launcher.mjs';
import { getLaunchableAgentsMap, listStudioAgents } from './agent_factory.mjs';
import { collectContextInventory } from './context_inventory.mjs';
import { handleMountCommand } from './ctl_mount.mjs';
import {
  MODULE_KEYS,
  VALID_ANCHOR_ROLES,
  VALID_POVS,
  VALID_PROSE_VARIANTS,
  assemblePromptPayload,
  getStatePaths,
  isValidDelimiter,
  loadState,
  normalizeProfileInput,
  sanitizeConvId,
} from './core_state.mjs';
import {
  VALID_LORE_MODES,
  cloneSessionToNextNewChat,
  exportSessionPreset,
  getLoreEntry,
  importSessionPreset,
  resetConversationMemory,
  resolveActiveLoreText,
  saveLoreEntry,
} from './lore_and_presets.mjs';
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
  dialogue: 'dialogueAgency',
  dialogueagency: 'dialogueAgency',
  prose: 'proseDedup',
  dedup: 'proseDedup',
  prosededup: 'proseDedup',
  cliche: 'cjkAntiCliche',
  anticliche: 'cjkAntiCliche',
  cjkanticliche: 'cjkAntiCliche',
  soft: 'softMetaphor',
  metaphor: 'softMetaphor',
  softmetaphor: 'softMetaphor',
  header: 'headerBar',
  headerbar: 'headerBar',
  thought: 'innerThought',
  innerthought: 'innerThought',
  cot: 'preflightCot',
  preflight: 'preflightCot',
  preflightcot: 'preflightCot',
};

const ROOT_BOOL_ALIASES = {
  badge: 'showInlineBadge',
  showinlinebadge: 'showInlineBadge',
  cdp: 'cdpCleanerEnabled',
  cdpcleanerenabled: 'cdpCleanerEnabled',
  decorator: 'uiDecoratorEnabled',
  uidecorator: 'uiDecoratorEnabled',
  uidecoratorenabled: 'uiDecoratorEnabled',
  automitigate: 'autoMitigate',
  mitigate: 'autoMitigate',
  radar: 'autoMitigate',
  repoguard: 'codeRepoGuard',
  coderepoguard: 'codeRepoGuard',
};

function parseBoolArg(raw, currentVal) {
  if (raw === undefined || raw === null || raw === '') return !currentVal;
  const v = String(raw).trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(v)) return true;
  if (['off', 'false', '0', 'no', 'disable', 'disabled'].includes(v)) return false;
  if (v === 'toggle') return !currentVal;
  throw new Error(`Invalid toggle value "${raw}" (expected on|off)`);
}

function parseExplicitConvId(raw, flagName) {
  const clean = sanitizeConvId(raw, '');
  if (!clean || clean === 'default') {
    throw new Error(
      `Invalid conversation ID "${String(raw ?? '')}" for ${flagName} (expected 1-128 chars [A-Za-z0-9._:-], cannot be "default")`
    );
  }
  return clean;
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
      const val = rawArgs[i + 1];
      if (val === undefined || String(val).startsWith('--')) {
        throw new Error('Flag --conv requires a conversation ID value');
      }
      explicitConv = true;
      convId = parseExplicitConvId(val, a);
      i += 1;
    } else if (a.startsWith('--conv=')) {
      const rawVal = a.slice('--conv='.length);
      if (!rawVal.trim()) throw new Error('Flag --conv= requires a non-empty conversation ID');
      explicitConv = true;
      convId = parseExplicitConvId(rawVal, '--conv=');
    } else {
      positional.push(a);
    }
  }

  if (!explicitConv && !forceGlobal) {
    const envConv = sanitizeConvId(
      process.env.RP_STUDIO_CONV_ID || process.env.ANTIGRAVITY_CONVERSATION_ID || '',
      ''
    );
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
  const loreText = resolveActiveLoreText(convId, state, null, process.env, { forPreview: true });
  const payload = assemblePromptPayload(state, { loreText });
  const paths = getStatePaths();
  const scopeInfo = getScopeInfo(convId);
  const lore = getLoreEntry(convId);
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
        proseVariant: state.proseVariant,
        anchorRole: state.anchorRole,
        showInlineBadge: state.showInlineBadge,
        cdpCleanerEnabled: state.cdpCleanerEnabled,
        uiDecoratorEnabled: state.uiDecoratorEnabled,
        autoMitigate: state.autoMitigate,
        codeRepoGuard: state.codeRepoGuard,
        forceReanchorSeq: state.forceReanchorSeq,
        loreChars: lore.text.length,
        loreMode: lore.injectMode,
        enabledModules,
        activeModulesInProfile: payload.activeModules,
        estimatedTokens: payload.estimatedTokens,
        dataDir: paths.dataDir,
      },
      null,
      2
    );
  }
  const modLabel =
    payload.activeModules.length > 0 ? payload.activeModules.join(', ') : 'none';
  return [
    `[RP Studio] target=${targetLabel} | profile=${state.profile} | spacer=${state.spacerMode} (${state.delimiter}) | pov=${state.pov} | prose=${state.proseVariant} | anchor=${state.anchorRole} | ~${payload.estimatedTokens} tokens`,
    `  active_modules: ${modLabel} | softMetaphor=${state.modules.softMetaphor ? 'on' : 'off'} | repoGuard=${state.codeRepoGuard ? 'on' : 'off'} | lore=${lore.text.length}c (${lore.injectMode}) | reanchor_seq=${state.forceReanchorSeq}`,
    `  data_dir: ${paths.dataDir}`,
  ].join('\n');
}

async function main() {
  try {
    const { asJson, forceGlobal, convId, args } = extractCliOptions(process.argv.slice(2));
    const cmd = (args[0] || 'status').toLowerCase();
    const saveOpts = { forceGlobal };

    if (cmd === 'status') {
      const state = forceGlobal ? loadState() : loadEffectiveState(convId);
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
      const rawLevel = String(args[1] ?? '').trim();
      if (!/^[0-3]$/.test(rawLevel)) {
        throw new Error('Usage: node ./scripts/ctl.mjs spacer <0|1|2|3> [delimiter]');
      }
      const level = Number(rawLevel);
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
          `Usage: node ./scripts/ctl.mjs toggle <${MODULE_KEYS.join('|')}|repoguard> [on|off]`
        );
      }
      const rootKey = ROOT_BOOL_ALIASES[keyRaw];
      const modKey = rootKey ? null : MODULE_ALIASES[keyRaw];
      if (!rootKey && !modKey) {
        throw new Error(`Unknown module "${args[1]}". Valid modules: ${MODULE_KEYS.join(', ')}`);
      }
      parseBoolArg(args[2], false);
      const next = saveEffectiveState(
        convId,
        (curr) => {
          if (rootKey) {
            return { ...curr, [rootKey]: parseBoolArg(args[2], curr[rootKey]) };
          }
          return {
            ...curr,
            modules: {
              ...curr.modules,
              [modKey]: parseBoolArg(args[2], curr.modules[modKey]),
            },
          };
        },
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

    if (cmd === 'prose' || cmd === 'prose-variant') {
      const proseVariant = String(args[1] || '').trim().toLowerCase();
      if (!VALID_PROSE_VARIANTS.includes(proseVariant)) {
        throw new Error(
          `Usage: node ./scripts/ctl.mjs prose <${VALID_PROSE_VARIANTS.join('|')}>`
        );
      }
      const next = saveEffectiveState(convId, { proseVariant }, process.env, saveOpts);
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'anchor') {
      const anchorRole = String(args[1] || '').trim().toLowerCase();
      if (!VALID_ANCHOR_ROLES.includes(anchorRole)) {
        throw new Error(`Usage: node ./scripts/ctl.mjs anchor <${VALID_ANCHOR_ROLES.join('|')}>`);
      }
      const next = saveEffectiveState(convId, { anchorRole }, process.env, saveOpts);
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'reanchor') {
      const next = saveEffectiveState(
        convId,
        (curr) => ({ ...curr, forceReanchorSeq: Number(curr.forceReanchorSeq || 0) + 1 }),
        process.env,
        saveOpts
      );
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'reset') {
      const next = resetConversationMemory(convId, process.env, {
        clearLore: args[1] === '--all',
      });
      console.log(formatSummary(next, convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'clone') {
      const { state } = cloneSessionToNextNewChat(convId);
      console.log(formatSummary(state, '', false, asJson));
      return;
    }

    if (cmd === 'inventory' || cmd === 'context') {
      const inv = collectContextInventory(process.env);
      const agents = listStudioAgents(process.env, inv);
      if (asJson) {
        console.log(JSON.stringify({ ok: true, inventory: inv, agents }, null, 2));
      } else {
        const s = inv.defaultAgentSummary;
        console.log(
          `[RP Studio Context] default=~${s.totalEstTokens}t (host:${s.breakdown.hostFloor}t sys:${s.breakdown.defaultSystem}t tools:${s.breakdown.tools}t mcp:${s.breakdown.mcp}t rules:${s.breakdown.rules}t skills:${s.breakdown.skills}t)`
        );
        console.log(
          `  mcp_servers(${inv.mcpServers.length}): ${inv.mcpServers.map((m) => `${m.id}[${m.globallyEnabled ? 'on' : 'off'}/${m.toolCount}t]`).join(', ') || 'none'}`
        );
        console.log(
          `  launchable_agents: main, ${agents.launchable.map((a) => `${a.name}(~${a.estTokens}t)`).join(', ')}`
        );
      }
      return;
    }

    if (cmd === 'agent') {
      const launchable = getLaunchableAgentsMap(process.env);
      const agentName = String(args[1] || '').trim().toLowerCase();
      if (!launchable.has(agentName)) {
        throw new Error(
          `Usage: node ./scripts/ctl.mjs agent <${Array.from(launchable.keys()).join('|')}>`
        );
      }
      const nav = await launchAgentInDesktopWindow(agentName, process.env);
      if (!nav || nav.ok !== true) {
        const detail = (nav && nav.error) || 'CDP navigation unavailable';
        const msg =
          `[RP Studio] CDP launch failed for "${agentName}": ${detail}. ` +
          `Fallback: run "agy --agent ${agentName}" in terminal.`;
        if (asJson) {
          console.error(JSON.stringify({ ok: false, agent: agentName, error: detail }, null, 2));
        } else {
          console.error(msg);
        }
        process.exit(1);
      }

      const meta = launchable.get(agentName);
      const presetAction = applyLinkedProfileAfterLaunch(
        agentName,
        meta?.linkedProfile || (agentName === 'main' ? 'tech' : 'keep'),
        convId,
        process.env
      );

      if (asJson) {
        console.log(
          JSON.stringify(
            {
              ok: true,
              agent: agentName,
              presetAction,
              pathname: nav.pathname || '/',
              activeChip: nav.activeChip || '',
            },
            null,
            2
          )
        );
      } else {
        console.log(
          `[RP Studio] Switched main agent -> ${agentName} (${presetAction}) | activeChip=${nav.activeChip || '(none)'}`
        );
      }
      return;
    }

    if (cmd === 'mount') {
      handleMountCommand(args.slice(1), { convId, forceGlobal, asJson });
      return;
    }

    if (cmd === 'lore') {
      const sub = String(args[1] || 'show').toLowerCase();
      if (sub === 'show') {
        console.log(JSON.stringify(getLoreEntry(convId), null, 2));
        return;
      }
      if (sub === 'clear') {
        saveLoreEntry(convId, { text: '' });
        console.log(formatSummary(loadEffectiveState(convId), convId, forceGlobal, asJson));
        return;
      }
      if (sub === 'mode') {
        const m = String(args[2] || '').toLowerCase();
        if (!VALID_LORE_MODES.includes(m)) {
          throw new Error(`Usage: node ./scripts/ctl.mjs lore mode <${VALID_LORE_MODES.join('|')}>`);
        }
        saveLoreEntry(convId, { injectMode: m });
        console.log(formatSummary(loadEffectiveState(convId), convId, forceGlobal, asJson));
        return;
      }
      saveLoreEntry(convId, { text: args.slice(1).join(' ') });
      console.log(formatSummary(loadEffectiveState(convId), convId, forceGlobal, asJson));
      return;
    }

    if (cmd === 'export') {
      const bundle = exportSessionPreset(convId);
      const outJson = `${JSON.stringify(bundle, null, 2)}\n`;
      if (args[1]) {
        writeFileSync(args[1], outJson, 'utf8');
        console.log(`[RP Studio] Preset exported -> ${args[1]}`);
      } else {
        process.stdout.write(outJson);
      }
      return;
    }

    if (cmd === 'import') {
      if (!args[1]) throw new Error('Usage: node ./scripts/ctl.mjs import <preset.json>');
      const bundle = JSON.parse(readFileSync(args[1], 'utf8'));
      const { state } = importSessionPreset(convId, bundle);
      console.log(formatSummary(state, convId, forceGlobal, asJson));
      return;
    }

    throw new Error(
      `Unknown command "${cmd}". Commands: status, scope, profile, spacer, toggle, pov, prose, anchor, reanchor, reset, clone, inventory, agent, mount, lore, export, import`
    );
  } catch (err) {
    console.error(`[RP Studio Error] ${err.message}`);
    process.exit(1);
  }
}

await main();
