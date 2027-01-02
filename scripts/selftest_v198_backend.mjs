/**
 * RP Studio v1.9.8 核心回归测试 A (p5 后端核心脚本与门禁验收)。
 * 严格隔离 RP_STUDIO_DATA_DIR / HOME / GEMINI / AGENTS 至临时目录。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { listStudioAgents, parseAgentMarkdown, saveCustomAgent } from './agent_factory.mjs';
import { redactMcpArgs } from './agent_markdown.mjs';
import { PLUGIN_ROOT, loadState, sanitizeConvId, saveState, withFileLock } from './core_state.mjs';
import { getLoreEntry, saveLoreEntry } from './lore_and_presets.mjs';
import { buildUnpackArgs } from './patch_asar_fallback.mjs';
import { evaluatePreInvocation } from './pre_invoke.mjs';
import { loadEffectiveState, saveEffectiveState, setScopeMode, stagePresetForNextNewChat } from './session_scope.mjs';
import { applyLinkedProfileAfterLaunch } from '../sidecars/panel/agent_api.mjs';

let passed = 0;
async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function makeTempEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-v198-be-'));
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const geminiDir = path.join(homeDir, '.gemini');
  const agentsDir = path.join(geminiDir, 'config', 'agents');
  const codeRepo = path.join(root, 'repo');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(codeRepo, { recursive: true });
  writeFileSync(path.join(codeRepo, 'package.json'), '{}', 'utf8');
  writeFileSync(
    path.join(agentsDir, 'alpha.md'),
    '---\n# managed-by: rp-studio-agent-factory\nname: "alpha"\ndescription: "alpha"\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\ninheritCustomizations: false\ninheritMcp: false\ntools:\n  - read_file\n---\nALPHA\n',
    'utf8'
  );
  const env = {
    ...process.env,
    RP_STUDIO_DATA_DIR: dataDir,
    RP_STUDIO_HOME_DIR: homeDir,
    RP_STUDIO_GEMINI_DIR: geminiDir,
    ANTIGRAVITY_GEMINI_DIR: geminiDir,
    RP_STUDIO_AGENTS_DIR: agentsDir,
    RP_STUDIO_NO_PTR_CACHE: '1',
  };
  return { root, dataDir, homeDir, geminiDir, agentsDir, codeRepo, env };
}

async function main() {
  console.log('=== RP Studio v1.9.8 后端核心回归 (p5) ===');
  const ctx = makeTempEnv();
  try {
    await check('1. p5-P1-1/P2-4: sanitizeConvId 拦截原型键 & withFileLock 正常重入', () => {
      for (const bad of ['__proto__', 'prototype', 'constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
        assert.equal(sanitizeConvId(bad, 'safe'), 'safe');
      }
      assert.equal(sanitizeConvId('abc-123', ''), 'abc-123');
      const lockTarget = path.join(ctx.dataDir, 'lock-test.json');
      assert.equal(withFileLock(lockTarget, () => 42), 42);
    });

    await check('2. p5-P1-2/P2-1: pre_invoke 双向代码仓护栏 + global Lore + session->global 不回滚宿主开关', () => {
      saveState({ codeRepoGuard: true, defaultAgentSwapTarget: 'alpha' }, ctx.env);
      saveEffectiveState('', { codeRepoGuard: false, profile: 'rp_full', spacerMode: 0 }, ctx.env);
      const rBypass = evaluatePreInvocation(
        { conversationId: 'new-bypass', invocationNum: 0, initialNumSteps: 0, workspacePaths: [ctx.codeRepo] },
        ctx.env
      );
      assert.ok(rBypass.output.injectSteps?.length > 0, '代码仓护栏关闭应允许首轮注入');

      stagePresetForNextNewChat({ profile: 'rp_full', spacerMode: 2, codeRepoGuard: true }, ctx.env);
      saveState({ codeRepoGuard: false }, ctx.env);
      const rKeep = evaluatePreInvocation(
        { conversationId: 'new-repo', invocationNum: 0, initialNumSteps: 0, workspacePaths: [ctx.codeRepo] },
        ctx.env
      );
      assert.deepEqual(rKeep.output, {});
      assert.equal(loadEffectiveState('', ctx.env).profile, 'rp_full', 'pendingNewConv 不应被误吞');

      saveEffectiveState('conv-g', { profile: 'rp_lite', spacerMode: 1 }, ctx.env);
      saveState({ defaultAgentSwapTarget: 'alpha' }, ctx.env);
      setScopeMode('global', 'conv-g', ctx.env);
      assert.equal(loadState(ctx.env).defaultAgentSwapTarget, 'alpha');

      saveState({ profile: 'rp_full', codeRepoGuard: false }, ctx.env);
      saveLoreEntry('', { text: 'Global lore test', injectMode: 'reanchor' }, ctx.env);
      const rLore = evaluatePreInvocation(
        { conversationId: 'conv-glore', invocationNum: 0, initialNumSteps: 0, workspacePaths: [] },
        ctx.env
      );
      assert.ok(JSON.stringify(rLore.output).includes('Global lore test'));
      assert.equal(getLoreEntry('conv-glore', ctx.env).text, 'Global lore test');
      setScopeMode('session', '', ctx.env);
      saveState({ profile: 'tech', spacerMode: 0, codeRepoGuard: true, defaultAgentSwapTarget: '' }, ctx.env);
    });

    await check('3. p5-P1-3/P1-4/P1-5/P2-2/P2-3/P2-5: 启动保 Lore、内联脱敏、sync_host、ctl_mount、agent 解析、unpack', () => {
      saveLoreEntry('', { text: 'Keep me', injectMode: 'reanchor' }, ctx.env);
      saveEffectiveState('', { profile: 'tech', spacerMode: 2 }, ctx.env);
      applyLinkedProfileAfterLaunch('rp-pure', 'rp_full', '', ctx.env);
      assert.equal(loadEffectiveState('', ctx.env).profile, 'rp_full');
      assert.equal(getLoreEntry('', ctx.env).text, 'Keep me');

      const red = redactMcpArgs([
        '--header=X-Api-Key: sk-secret-123',
        '--headers=Authorization: ApiKey xyz',
        '-HX-Token: raw-tok',
        '--headers',
        'X-Custom: top-secret',
      ]);
      for (const s of ['sk-secret-123', 'xyz', 'raw-tok', 'top-secret']) {
        assert.equal(red.join(' ').includes(s), false, `secret leaked: ${s}`);
      }

      const syncSrc = readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'sync_host.mjs'), 'utf8');
      const syncEntriesBlock = syncSrc.match(/const SYNC_ENTRIES = \[([\s\S]*?)\];/)[1];
      assert.equal(syncEntriesBlock.includes("'skills'"), false);

      saveState({ defaultAgentSwapTarget: 'alpha' }, ctx.env);
      const badCtl = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), 'mount', 'kernel', 'bad.name', '--global'],
        { encoding: 'utf8', env: ctx.env }
      );
      assert.notEqual(badCtl.status, 0);
      assert.equal(loadState(ctx.env).defaultAgentSwapTarget, 'alpha');

      writeFileSync(path.join(ctx.agentsDir, 'README.md'), '# just docs\n', 'utf8');
      writeFileSync(path.join(ctx.agentsDir, 'only-sub.md'), '---\nname: only-sub\nsubagent: true\n---\nsub\n', 'utf8');
      assert.equal(parseAgentMarkdown('---\nname: only-sub\nsubagent: true\n---\nsub\n', 'only-sub').mainAgent, false);
      assert.equal(saveCustomAgent({ name: 'managed-one', description: 'm', tools: ['read_file'], hooks: [] }, ctx.env).ok, true);
      const idxPath = path.join(ctx.dataDir, 'custom_agents.json');
      const idx = JSON.parse(readFileSync(idxPath, 'utf8'));
      idx.agents['managed-one'].mcpServerIds = ['stale-mcp'];
      idx.agents['managed-one'].rules = ['/stale/rule.md'];
      writeFileSync(idxPath, JSON.stringify(idx), 'utf8');
      const listing = listStudioAgents(ctx.env);
      assert.equal(listing.externalAgents.some((a) => a.name === 'readme' || a.name === 'only-sub'), false);
      const mOne = listing.customAgents.find((a) => a.name === 'managed-one');
      assert.deepEqual(mOne.mcpServerIds, []);
      assert.deepEqual(mOne.rules, []);

      const fakeAsar = path.join(ctx.root, 'app.asar');
      mkdirSync(path.join(`${fakeAsar}.unpacked`, 'node_modules'), { recursive: true });
      writeFileSync(path.join(`${fakeAsar}.unpacked`, 'rg.exe'), 'x');
      assert.deepEqual(buildUnpackArgs(fakeAsar), ['--unpack-dir', 'node_modules', '--unpack', 'rg.exe']);
    });
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
  console.log(`\nV1.9.8 BACKEND SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

await main();
