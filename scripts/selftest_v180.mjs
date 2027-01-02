/**
 * RP Studio v1.8.0 专项防回归自检 (selftest_v180.mjs)。
 * 覆盖：Radar 误报根治、session_mounts 多会话与 autoContinue 防死循环、mount_compiler 白名单/脱敏/agents 保留、
 * cdp_default_swap 1.8.0 全周期、ctl.mjs mount CLI、index.html 旧启动栏清理与 mount_api 路由安全。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SWAP_VERSION,
  buildClientDefaultSwapScript,
  installDefaultSwapInWindow,
} from '../sidecars/panel/cdp_default_swap.mjs';
import { applyMountAction } from '../sidecars/panel/mount_api.mjs';
import {
  buildPublicMountsSnapshot,
  buildSwapRuntimeBundle,
  compileMountProfile,
} from '../sidecars/panel/mount_compiler.mjs';
import { analyzeTrajectoryTurn } from '../sidecars/panel/radar_classifier.mjs';
import { buildWindowTrajectoryProbeScript } from '../sidecars/panel/radar_probe.mjs';
import { PLUGIN_ROOT, saveState } from './core_state.mjs';
import {
  claimPendingNewConvMount,
  clearConvMount,
  consumeAutoContinue,
  enqueueAutoContinue,
  getEffectiveConvMount,
  setMountHostFlags,
  updateConvMount,
} from './session_mounts.mjs';

const SVC = '/exa.language_server_pb.LanguageServerService/';
const ORIGIN = 'http://127.0.0.1:60103';
let passed = 0;

async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function setupTempEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-v180-test-'));
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const geminiRoot = path.join(homeDir, '.gemini');
  const cfgDir = path.join(geminiRoot, 'config');
  const agentsDir = path.join(cfgDir, 'agents');
  const skillDir = path.join(cfgDir, 'skills', 'demo-skill');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(skillDir, { recursive: true });

  writeFileSync(
    path.join(cfgDir, 'mcp_config.json'),
    JSON.stringify(
      {
        mcpServers: {
          'secret-stdio': {
            command: 'node',
            args: ['server.js'],
            disabled: true,
            env: { SUPER_SECRET_TOKEN: 'sk-test-never-leak-123456' },
          },
          'secret-http': {
            serverUrl: 'https://example.invalid/mcp',
            disabled: true,
            headers: { Authorization: 'Bearer secret-hdr-999' },
          },
        },
      },
      null,
      2
    ),
    'utf8'
  );

  writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: demo-skill\ndescription: Demo skill for v1.8.0 self test.\n---\n# Demo\n',
    'utf8'
  );

  const makeAgent = (name, tools, extra = '') =>
    [
      '---',
      '# managed-by: rp-studio-agent-factory',
      `name: "${name}"`,
      `description: "${name} desc"`,
      'mainAgent: true',
      'subagent: false',
      'excludeDefaultComponents: true',
      'inheritCustomizations: false',
      'inheritMcp: false',
      'tools:',
      ...(tools.length ? tools.map((t) => `  - ${t}`) : []),
      '---',
      '',
      `PROMPT_FOR_${name}`,
      extra,
      '',
    ].join('\n');

  writeFileSync(
    path.join(agentsDir, 'alpha-core.md'),
    makeAgent('alpha-core', ['read_file', 'invoke_subagent', 'send_message'], '## 内置子代理协作\n- research/self'),
    'utf8'
  );
  writeFileSync(path.join(agentsDir, 'beta-core.md'), makeAgent('beta-core', ['search_web']), 'utf8');
  writeFileSync(
    path.join(agentsDir, 'pure-zero.md'),
    [
      '---',
      '# managed-by: rp-studio-agent-factory',
      'name: "pure-zero"',
      'description: "zero tool agent"',
      'mainAgent: true',
      'subagent: false',
      'excludeDefaultComponents: true',
      'inheritCustomizations: false',
      'inheritMcp: false',
      'tools: []',
      '---',
      'PURE_ZERO_BODY',
    ].join('\n'),
    'utf8'
  );

  return {
    root,
    env: {
      ...process.env,
      RP_STUDIO_DATA_DIR: dataDir,
      RP_STUDIO_HOME_DIR: homeDir,
      RP_STUDIO_GEMINI_DIR: geminiRoot,
      RP_STUDIO_AGENTS_DIR: agentsDir,
    },
  };
}

function createMockWindow() {
  const fetchCalls = [];
  const wsSent = [];
  const store = new Map();
  class MockWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this._ls = new Map();
    }
    addEventListener(type, fn) {
      if (!this._ls.has(type)) this._ls.set(type, new Set());
      this._ls.get(type).add(fn);
    }
    emit(type, data) {
      for (const fn of this._ls.get(type) || []) fn({ data });
    }
    send(data) {
      wsSent.push(data);
    }
  }
  const win = {
    location: { origin: ORIGIN, host: '127.0.0.1:60103', href: `${ORIGIN}/` },
    document: { title: 'Antigravity', documentElement: { dataset: {} } },
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    WebSocket: MockWS,
    async fetch(url, init) {
      fetchCalls.push({ url: String(url), init });
      return { ok: true, async json() { return {}; }, clone() { return this; } };
    },
  };
  return { win, MockWS, fetchCalls, wsSent };
}

async function main() {
  console.log('=== RP Studio v1.8.0 专项防回归自检 ===');
  const { root, env } = setupTempEnv();
  try {
    await check('1. Radar 误报根治：task_notification/agentMessage 与中途换核 sysChars 变化均豁免', () => {
      const probeSrc = buildWindowTrajectoryProbeScript('conv-notice');
      assert.ok(probeSrc.includes('sm.message'));
      assert.ok(probeSrc.includes('agentMessage?.content'));
      assert.ok(probeSrc.includes('isSystemNotice'));

      const noticeRes = analyzeTrajectoryTurn({
        ok: true,
        conversationId: 'conv-notice',
        calls: [
          { lastStepIdx: 72, promptTokens: 130746, outputTokens: 775, thinkingOutputTokens: 699, responseOutputTokens: 76, systemPromptChars: 0, toolsCount: 0, hasSystemPrompt: false, hasTools: false },
          { lastStepIdx: 74, promptTokens: 132482, outputTokens: 2859, thinkingOutputTokens: 1757, responseOutputTokens: 1102, systemPromptChars: 0, toolsCount: 0, hasSystemPrompt: false, hasTools: false },
        ],
        steps: [
          { idx: 72, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
          { idx: 73, type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE', sysText: 'Task finished', isSystemNotice: true },
          { idx: 74, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
        ],
      });
      assert.equal(noticeRes.level, 'ok');
      assert.equal(noticeRes.signal, 'tool_or_skill_exempt');
      assert.ok(noticeRes.detail.includes('系统通知'));

      const shiftRes = analyzeTrajectoryTurn({
        ok: true,
        conversationId: 'conv-shift',
        calls: [
          { lastStepIdx: 10, promptTokens: 5000, outputTokens: 100, thinkingOutputTokens: 0, responseOutputTokens: 100, systemPromptChars: 1200, toolsCount: 3, hasSystemPrompt: true, hasTools: true },
          { lastStepIdx: 12, promptTokens: 6100, outputTokens: 100, thinkingOutputTokens: 0, responseOutputTokens: 100, systemPromptChars: 2400, toolsCount: 3, hasSystemPrompt: true, hasTools: true },
        ],
        steps: [
          { idx: 10, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
          { idx: 11, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userText: '继续' },
          { idx: 12, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
        ],
      });
      assert.equal(shiftRes.level, 'ok');
      assert.equal(shiftRes.signal, 'tool_or_skill_exempt');
      assert.ok(shiftRes.detail.includes('系统提示词显著变化'));
    });

    await check('2. session_mounts：单对话覆写/off/空白页单次领用与 autoContinue 防死循环', () => {
      updateConvMount('', { kernel: 'beta-core', mcpIds: ['secret-stdio'] }, env);
      assert.equal(getEffectiveConvMount('', env).isPending, true);
      const claimed = claimPendingNewConvMount('conv-new-1', env);
      assert.equal(claimed.claimed, true);
      assert.equal(claimed.kernel, 'beta-core');
      assert.equal(getEffectiveConvMount('', env).hasOverride, false);

      updateConvMount('conv-off', { kernel: 'off' }, env);
      assert.equal(getEffectiveConvMount('conv-off', env).kernel, 'off');
      clearConvMount('conv-off', env);
      assert.equal(getEffectiveConvMount('conv-off', env).hasOverride, false);

      const t1 = enqueueAutoContinue('conv-ac', { prompt: 'go 1', maxChain: 2 }, env);
      assert.equal(t1.ok, true);
      assert.equal(consumeAutoContinue('conv-ac', 'wrong-id', env), null);
      assert.equal(consumeAutoContinue('conv-ac', t1.ticket.ticketId, env)?.chainCount, 1);
      const t2 = enqueueAutoContinue('conv-ac', { prompt: 'go 2', maxChain: 2 }, env);
      assert.equal(t2.ok, true);
      assert.equal(consumeAutoContinue('conv-ac', t2.ticket.ticketId, env)?.chainCount, 2);
      const t3 = enqueueAutoContinue('conv-ac', { prompt: 'go 3', maxChain: 2 }, env);
      assert.equal(t3.ok, false);
      assert.equal(t3.reason, 'chain_limit');
    });

    await check('3. mount_compiler：白名单过滤、脱敏快照零密钥与 discoveryConfig.agents 保留', () => {
      const compiled = compileMountProfile(
        {
          kernelTarget: 'alpha-core',
          mcpIds: ['secret-stdio', 'secret-http', 'evil-unlisted-mcp'],
          skillIds: ['demo-skill', 'nonexistent-skill'],
          aiSelfMountHintEnabled: true,
        },
        env
      );
      assert.equal(compiled.mode, 'swap');
      assert.deepEqual(compiled.mountedMcpIds, ['secret-stdio', 'secret-http']);
      assert.deepEqual(compiled.mountedSkillIds, ['global:demo-skill']);
      assert.equal(compiled.singleMixinConfig.tools.some((t) => t.name === 'call_mcp_tool'), false);
      assert.ok(compiled.singleMixinConfig.promptSections.some((s) => s.builtinName === 'mcp_servers'));
      assert.ok(compiled.singleMixinConfig.promptSections.some((s) => s.builtinName === 'skills'));
      assert.ok(compiled.orcMixinConfig.promptSections.some((s) => s.builtinName === 'plan_execute_protocol'));
      assert.deepEqual(compiled.mcpToolConfig, { forceDisable: false, nonBlockingTurnLoad: false });
      assert.deepEqual(compiled.discoveryConfig.agents.builtinAgentNames, [
        'browser',
        'research',
        'image-generator',
        'self',
      ]);
      assert.ok(compiled.hintText.includes('<available_mounts>'));
      assert.equal(compiled.hintText.includes('sk-test-never-leak'), false);

      // 无 MCP/技能时，含 invoke_subagent 的内核也必须携带 discoveryConfig.agents（防 ORC Mixin 拦截内置子代理）
      const plainWithSub = compileMountProfile({ kernelTarget: 'alpha-core' }, env);
      assert.deepEqual(plainWithSub.discoveryConfig?.agents?.builtinAgentNames, [
        'browser',
        'research',
        'image-generator',
        'self',
      ]);
      const pureNoSub = compileMountProfile({ kernelTarget: 'pure-zero' }, env);
      assert.equal(pureNoSub.discoveryConfig?.agents, undefined);

      const pubJson = JSON.stringify(buildPublicMountsSnapshot('conv-pub', 'alpha-core', env));
      assert.equal(pubJson.includes('sk-test-never-leak-123456'), false);
      assert.equal(pubJson.includes('secret-hdr-999'), false);
      assert.equal(pubJson.includes('example.invalid'), false);
      assert.equal(pubJson.includes('SUPER_SECRET_TOKEN'), false);
    });

    await check('4. cdp_default_swap 1.9.0-swap.1 全周期：换芯/省流/中途热换核/热挂 MCP/ORC/off/兼容单 profile', async () => {
      assert.equal(DEFAULT_SWAP_VERSION, '1.9.8-swap.1');
      saveState({ defaultAgentSwapTarget: 'alpha-core' }, env);
      const bundle = buildSwapRuntimeBundle('alpha-core', env);
      const script = buildClientDefaultSwapScript(bundle);
      assert.doesNotThrow(() => new Function(`return (${script})`));

      const { win, MockWS, wsSent } = createMockWindow();
      const res = installDefaultSwapInWindow(win, bundle, (await import('../sidecars/panel/cdp_default_swap_builder.mjs')).defaultSwapClientHelpers);
      assert.equal(res.version, DEFAULT_SWAP_VERSION);

      const ws = new MockWS('ws://127.0.0.1:60103/connect-websocket');
      ws.send(JSON.stringify({ streamId: 's1', type: 'start', procedure: `${SVC}StartCascade`, payload: {} }));
      const startMsg = JSON.parse(wsSent.pop());
      assert.equal(startMsg.payload.customAgentSpec.customAgent.toolNames.length, 3);
      ws.emit('message', JSON.stringify({ streamId: 's1', type: 'data', payload: { cascadeId: 'c-dyn' } }));
      ws.emit('message', JSON.stringify({ streamId: 's1', type: 'end' }));

      // 同核省流续聊：仅剥离 customAgentSpec，不重发 declarativeMixinConfig
      ws.send(JSON.stringify({
        streamId: 's2', type: 'start', procedure: `${SVC}SendUserCascadeMessage`,
        payload: { cascadeId: 'c-dyn', customAgentSpec: { builtinAgent: {} }, cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M527' } } },
      }));
      const sameTurn = JSON.parse(wsSent.pop());
      assert.equal('customAgentSpec' in sameTurn.payload, false);
      assert.equal(sameTurn.payload.cascadeConfig.plannerConfig.declarativeMixinConfig, undefined);
      assert.deepEqual(sameTurn.payload.cascadeConfig.plannerConfig.toolConfig.mcp, { forceDisable: true });

      // 中途热换为 beta-core + 挂载 secret-stdio + demo-skill
      updateConvMount('c-dyn', { kernel: 'beta-core', mcpIds: ['secret-stdio'], skillIds: ['global:demo-skill'] }, env);
      win.__rpStudioDefaultSwap.update(buildSwapRuntimeBundle('alpha-core', env));
      ws.send(JSON.stringify({
        streamId: 's3', type: 'start', procedure: `${SVC}SendUserCascadeMessage`,
        payload: { cascadeId: 'c-dyn', customAgentSpec: { builtinAgent: {} }, cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M527' } } },
      }));
      const swapTurn = JSON.parse(wsSent.pop());
      const spc = swapTurn.payload.cascadeConfig.plannerConfig;
      assert.deepEqual(spc.declarativeMixinConfig.tools.map((t) => t.name), ['search_web']);
      assert.equal(spc.customizationDiscoveryConfig.mcp.servers[0].serverName, 'secret-stdio');
      assert.equal(spc.customizationDiscoveryConfig.skills.skillsPaths.length, 1);
      assert.deepEqual(spc.toolConfig.mcp, { forceDisable: false, nonBlockingTurnLoad: false });

      // 切折叠 ORC 保留热挂载
      ws.send(JSON.stringify({
        streamId: 's4', type: 'start', procedure: `${SVC}SendUserCascadeMessage`,
        payload: {
          cascadeId: 'c-dyn',
          customAgentSpec: { builtinAgent: { defaultAgent: { planExecute: true } } },
          cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M535' } },
        },
      }));
      const orcTurn = JSON.parse(wsSent.pop());
      assert.ok(orcTurn.payload.cascadeConfig.plannerConfig.declarativeMixinConfig.tools.some((t) => t.name === 'exit_plan_mode'));
      assert.equal(orcTurn.payload.cascadeConfig.plannerConfig.customizationDiscoveryConfig.mcp.servers[0].serverName, 'secret-stdio');

      // 卸载 MCP 并切纯零工具内核
      updateConvMount('c-dyn', { kernel: 'pure-zero', mcpIds: [], skillIds: [] }, env);
      win.__rpStudioDefaultSwap.update(buildSwapRuntimeBundle('alpha-core', env));
      ws.send(JSON.stringify({
        streamId: 's5', type: 'start', procedure: `${SVC}SendUserCascadeMessage`,
        payload: { cascadeId: 'c-dyn', cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M527' } } },
      }));
      const zeroTurn = JSON.parse(wsSent.pop());
      assert.deepEqual(zeroTurn.payload.cascadeConfig.plannerConfig.declarativeMixinConfig.tools, []);
      assert.deepEqual(zeroTurn.payload.cascadeConfig.plannerConfig.toolConfig.mcp, { forceDisable: true });

      const statsJson = JSON.stringify(win.__rpStudioDefaultSwap.getStats());
      assert.equal(statsJson.includes('sk-test-never-leak'), false);
    });

    await check('5. ctl.mjs mount CLI 全子命令隔离测试与 mount_api 白名单拒收', () => {
      const run = (args) => {
        const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), ...args], {
          encoding: 'utf8',
          env,
        });
        assert.equal(r.status, 0, `ctl failed (${args.join(' ')}): ${r.stderr}`);
        return r.stdout;
      };
      const listOut = JSON.parse(run(['mount', 'list', '--json']));
      assert.equal(listOut.ok, true);
      assert.equal(JSON.stringify(listOut).includes('sk-test-never-leak'), false);
      run(['mount', 'hint', 'on']);
      run(['mount', 'auto-continue', 'on']);
      run(['--conv', 'conv-cli', 'mount', 'kernel', 'beta-core']);
      run(['--conv', 'conv-cli', 'mount', 'add', '--mcp', 'secret-stdio', '--skill', 'demo-skill', '--auto-continue']);
      const st = JSON.parse(run(['--conv', 'conv-cli', 'mount', 'status', '--json']));
      assert.equal(st.convKernel, 'beta-core');
      assert.deepEqual(st.mountedMcpIds, ['secret-stdio']);
      assert.deepEqual(st.mountedSkillIds, ['global:demo-skill']);
      run(['--conv', 'conv-cli', 'mount', 'remove', '--mcp', 'secret-stdio']);
      run(['--conv', 'conv-cli', 'mount', 'clear']);

      assert.equal(applyMountAction('conv-api', { action: 'toggle_mcp', mcpId: 'evil-mcp', enabled: true }, env).ok, false);
      assert.equal(applyMountAction('conv-api', { action: 'set_conv_kernel', kernel: '../evil' }, env).ok, false);
      assert.equal(applyMountAction('conv-api', { action: 'set_conv_kernel', kernel: 'beta-core' }, env).ok, true);
      setMountHostFlags({ aiSelfMountHintEnabled: false, aiAutoContinueEnabled: false }, env);
    });

    await check('6. index.html 移除旧 #pureLauncherBox 并接入 #kernelMountBox 与 swap_ui.js', () => {
      const html = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/index.html'), 'utf8');
      const swapUi = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/swap_ui.js'), 'utf8');
      assert.equal(html.includes('pureLauncherBox'), false);
      assert.ok(html.includes('id="kernelMountBox"'));
      assert.ok(html.includes('src="/swap_ui.js"'));
      assert.ok(swapUi.includes('selConvSwap') && swapUi.includes('mountMcpList') && swapUi.includes('swAiAutoContinue'));
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`\nV1.8.0 SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

await main();
