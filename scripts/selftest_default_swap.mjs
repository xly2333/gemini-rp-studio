/**
 * 官方默认主代理「原壳换芯」双通道与智能双分支回归自检 (selftest_default_swap.mjs)。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installAgentBridgeInWindow } from '../sidecars/panel/cdp_agent_bridge.mjs';
import {
  DEFAULT_SWAP_VERSION,
  buildClientDefaultSwapScript,
  installDefaultSwapInWindow,
} from '../sidecars/panel/cdp_default_swap.mjs';
import {
  DEFAULT_SWAP_REMOVE_SECTIONS,
  buildDefaultSwapProfile,
  sanitizeSwapTarget,
} from '../sidecars/panel/default_swap_profile.mjs';
import { DEFAULT_STATE, loadState, normalizeState } from './core_state.mjs';
import { loadEffectiveState, saveEffectiveState } from './session_scope.mjs';

const SVC = '/exa.language_server_pb.LanguageServerService/';
const ORIGIN = 'http://127.0.0.1:60103';
let passed = 0;

async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function setupTempEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-swap-test-'));
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const geminiDir = path.join(homeDir, '.gemini', 'config');
  const agentsDir = path.join(geminiDir, 'agents');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });

  writeFileSync(
    path.join(agentsDir, 'dev-core.md'),
    [
      '---',
      '# managed-by: rp-studio-agent-factory',
      'name: "dev-core"',
      'description: "精简开发代理"',
      'mainAgent: true',
      'subagent: false',
      'excludeDefaultComponents: true',
      'inheritCustomizations: true',
      'inheritMcp: false',
      'tools:',
      '  - read_file',
      '  - invoke_subagent',
      '  - send_message',
      '---',
      '',
      '聚焦用户目标，给出简洁中文答复。',
      '',
      '## 内置子代理协作',
      '- research 查大范围代码，self 做独立分身。',
      '',
      '<!-- rp-studio:attached-context:start -->',
      '<user_rules><RULE[AGENTS.md]>全局规则</RULE[AGENTS.md]></user_rules>',
      '<skills>- team (C:/skills/team/SKILL.md)</skills>',
      '<!-- rp-studio:attached-context:end -->',
      '',
    ].join('\n'),
    'utf8'
  );

  writeFileSync(
    path.join(agentsDir, 'rp-custom.md'),
    [
      '---',
      '# managed-by: rp-studio-agent-factory',
      'name: "rp-custom"',
      'description: "零工具叙事代理"',
      'mainAgent: true',
      'subagent: false',
      'excludeDefaultComponents: true',
      'inheritCustomizations: false',
      'inheritMcp: false',
      'tools: []',
      '---',
      '',
      '纯净叙事正文。',
      '',
    ].join('\n'),
    'utf8'
  );

  return {
    root,
    env: {
      ...process.env,
      RP_STUDIO_DATA_DIR: dataDir,
      RP_STUDIO_HOME_DIR: homeDir,
      RP_STUDIO_GEMINI_DIR: geminiDir,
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
    emit(data) {
      for (const fn of this._ls.get('message') || []) fn({ data });
    }
  }
  MockWS.prototype.send = function baseSend(data) {
    wsSent.push(data);
  };

  let fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    let bodyText = '';
    if (init?.body !== undefined) {
      bodyText =
        typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body);
    } else if (typeof Request === 'function' && input instanceof Request) {
      bodyText = await input.clone().text();
    }
    fetchCalls.push({ url, bodyText });
    const obj = url.endsWith('/StartCascade') ? { cascadeId: 'conv-fetch-1' } : {};
    return {
      ok: true,
      status: 200,
      clone: () => ({ json: async () => obj }),
      json: async () => obj,
    };
  };

  const win = {
    location: new URL(`${ORIGIN}/`),
    document: { title: 'Antigravity', documentElement: { dataset: {} } },
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    WebSocket: MockWS,
    fetch: async function baseFetch(input, init) {
      return fetchImpl(input, init);
    },
  };
  return {
    win,
    fetchCalls,
    wsSent,
    store,
    setFetchImpl(fn) {
      fetchImpl = fn;
    },
  };
}

const wsFrame = (streamId, method, payload) =>
  JSON.stringify({ streamId, type: 'start', procedure: `${SVC}${method}`, payload });

async function main() {
  const temp = setupTempEnv();
  try {
    await check('1. default_swap_profile 编译工具/子代理门控与 ORC 去重', async () => {
      assert.equal(sanitizeSwapTarget('main'), '');
      assert.equal(sanitizeSwapTarget('default'), '');
      assert.equal(sanitizeSwapTarget('../evil'), '');
      assert.equal(sanitizeSwapTarget('DEV-CORE'), 'dev-core');

      const dev = buildDefaultSwapProfile('dev-core', temp.env);
      assert.equal(dev?.toolCount, 3);
      assert.equal(dev?.hasSubagentTool, true);
      assert.deepEqual(dev.customAgentSpec.customAgent.toolNames, ['read_file', 'invoke_subagent', 'send_message']);
      assert.deepEqual(dev.customAgentSpec.customAgent.preInvocationHooks, ['context_summary']);
      assert.ok(dev.customAgentSpec.customAgent.systemPromptSections[0].content.includes('<user_rules>'));
      assert.deepEqual(dev.customAgentSpec.agents.builtinAgentNames, ['browser', 'research', 'image-generator', 'self']);
      assert.deepEqual(
        dev.orcMixinConfig.tools.map((t) => t.name),
        ['read_file', 'invoke_subagent', 'send_message', 'enter_plan_mode', 'exit_plan_mode']
      );
      assert.ok(dev.orcMixinConfig.promptSections.some((s) => s.builtinName === 'plan_execute_protocol'));
      assert.deepEqual(dev.orcPromptCustomization.removePromptSections, [...DEFAULT_SWAP_REMOVE_SECTIONS]);
      const idSec = dev.orcPromptCustomization.replacePromptSections.find((s) => s.title === 'identity');
      const subSec = dev.orcPromptCustomization.replacePromptSections.find((s) => s.title === 'subagents');
      const skillSec = dev.orcPromptCustomization.replacePromptSections.find((s) => s.title === 'skills');
      assert.ok(idSec?.content.includes('聚焦用户目标'));
      assert.equal(idSec.content.includes('<user_rules>'), false);
      assert.equal(idSec.content.includes('内置子代理协作'), false);
      assert.ok(subSec?.content.includes('research 查大范围代码'));
      assert.ok(skillSec?.content.includes('<skills>'));

      for (const zeroName of ['rp-custom', 'rp-pure']) {
        const zp = buildDefaultSwapProfile(zeroName, temp.env);
        assert.equal(zp?.hasSubagentTool, false);
        assert.equal(zp?.customAgentSpec.agents, undefined);
      }
      assert.equal(buildDefaultSwapProfile('missing-agent', temp.env), null);
    });

    await check('2. core_state & session_scope 宿主级 defaultAgentSwapTarget 同步与清洗', async () => {
      assert.equal(DEFAULT_STATE.defaultAgentSwapTarget, '');
      assert.equal(normalizeState({ defaultAgentSwapTarget: 'DEV-CORE' }).defaultAgentSwapTarget, 'dev-core');
      assert.equal(normalizeState({ defaultAgentSwapTarget: 'main' }).defaultAgentSwapTarget, '');
      assert.equal(normalizeState({ defaultAgentSwapTarget: '../bad' }).defaultAgentSwapTarget, '');

      const sA = saveEffectiveState('conv-a', { defaultAgentSwapTarget: 'dev-core', delimiter: '%%' }, temp.env);
      assert.equal(sA.defaultAgentSwapTarget, 'dev-core');
      assert.equal(loadState(temp.env).defaultAgentSwapTarget, 'dev-core');
      const sB = loadEffectiveState('conv-b', temp.env);
      assert.equal(sB.defaultAgentSwapTarget, 'dev-core');
      assert.equal(sB.delimiter, '@@');
    });

    await check('3. 纯闭包 new Function 编译 + 与 bridge / antigravity-zh 三层共存与还原', async () => {
      const dev = buildDefaultSwapProfile('dev-core', temp.env);
      const { win } = createMockWindow();
      const origFetch = win.fetch;
      const origWsSend = win.WebSocket.prototype.send;
      const zhFetch = function zhWrapped() {
        return origFetch.apply(this, arguments);
      };
      win.fetch = zhFetch;

      assert.equal(installAgentBridgeInWindow(win, true).status, 'installed');
      const r1 = new Function('globalThis', `return (${buildClientDefaultSwapScript(dev)});`)(win);
      assert.equal(r1.status, 'installed');
      assert.equal(r1.version, DEFAULT_SWAP_VERSION);
      assert.deepEqual(
        installDefaultSwapInWindow(
          { document: { title: 'RP Studio', documentElement: { dataset: { rpStudioPanel: 'true' } } }, fetch: origFetch },
          dev
        ),
        { skipped: 'self_panel' }
      );
      assert.equal(installDefaultSwapInWindow(win, dev).status, 'updated');

      assert.equal(win.__rpStudioDefaultSwap.destroy(), true);
      assert.equal(win.__rpStudioAgentBridge.destroy(), true);
      assert.equal(win.fetch, zhFetch);
      assert.equal(win.WebSocket.prototype.send, origWsSend);
    });

    await check('4. WebSocket 双分支生命周期（单模型 → ORC → 单模型 + 裸 GetSlashCommands）', async () => {
      const dev = buildDefaultSwapProfile('dev-core', temp.env);
      const { win, wsSent, store } = createMockWindow();
      installDefaultSwapInWindow(win, dev);
      const ws = new win.WebSocket('ws://127.0.0.1:60103/connect-websocket');

      ws.send(wsFrame('s1', 'StartCascade', { customAgentSpec: { builtinAgent: { defaultAgent: { isInteractive: true } } } }));
      const p0 = JSON.parse(wsSent[0]).payload;
      assert.deepEqual(p0.customAgentSpec.customAgent.toolNames, ['read_file', 'invoke_subagent', 'send_message']);

      ws.emit(JSON.stringify({ streamId: 's1', type: 'headers' }));
      ws.emit(JSON.stringify({ streamId: 's1', type: 'data', payload: { cascadeId: 'conv-ws-1' } }));
      ws.emit(JSON.stringify({ streamId: 's1', type: 'end', statusCode: 200 }));
      assert.ok(
        JSON.parse(store.get('__rpStudioDefaultSwappedConvs')).some((x) =>
          Array.isArray(x) ? x[0] === 'conv-ws-1' : x === 'conv-ws-1'
        )
      );

      ws.send(wsFrame('s2', 'SendUserCascadeMessage', {
        cascadeId: 'conv-ws-1',
        customAgentSpec: { builtinAgent: { defaultAgent: { isInteractive: true } } },
        cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M532' } },
      }));
      const t1 = JSON.parse(wsSent[1]).payload;
      assert.equal('customAgentSpec' in t1, false);
      assert.equal(t1.cascadeConfig.plannerConfig.promptSectionCustomizationConfig, undefined);

      ws.send(wsFrame('s3', 'SendUserCascadeMessage', {
        cascadeId: 'conv-ws-1',
        customAgentSpec: { builtinAgent: { defaultAgent: { isInteractive: true, planExecute: true } } },
        cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M402', planExecuteConfig: { executionModel: 'MODEL_PLACEHOLDER_M558' } } },
      }));
      const t2 = JSON.parse(wsSent[2]).payload;
      assert.equal('customAgentSpec' in t2, false);
      assert.deepEqual(
        t2.cascadeConfig.plannerConfig.declarativeMixinConfig.tools.map((t) => t.name),
        ['read_file', 'invoke_subagent', 'send_message', 'enter_plan_mode', 'exit_plan_mode']
      );
      assert.ok(
        t2.cascadeConfig.plannerConfig.declarativeMixinConfig.promptSections.some(
          (s) => s.builtinName === 'plan_execute_protocol'
        )
      );

      ws.send(wsFrame('s4', 'SendUserCascadeMessage', {
        cascadeId: 'conv-ws-1',
        customAgentSpec: { builtinAgent: { defaultAgent: { isInteractive: true } } },
        cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M532' } },
      }));
      const t3 = JSON.parse(wsSent[3]).payload;
      assert.equal('customAgentSpec' in t3, false);
      assert.equal(t3.cascadeConfig.plannerConfig.declarativeMixinConfig, undefined);

      ws.send(wsFrame('s5', 'GetSlashCommands', { cascadeId: 'conv-ws-1' }));
      assert.equal(JSON.parse(wsSent[4]).payload.cascadeConfig.plannerConfig.planModel, 'MODEL_PLACEHOLDER_M532');

      const st = win.__rpStudioDefaultSwap.getStats();
      assert.equal(st.swappedStarts, 1);
      assert.equal(st.singleTurns, 2);
      assert.equal(st.orcTurns, 1);
      assert.equal(st.slashPatches, 1);
      win.__rpStudioDefaultSwap.destroy();
    });

    await check('5. Fetch 回退通道（Uint8Array / Request）与旧默认会话降级', async () => {
      const dev = buildDefaultSwapProfile('dev-core', temp.env);
      const { win, fetchCalls } = createMockWindow();
      installDefaultSwapInWindow(win, dev);

      await win.fetch(`${ORIGIN}${SVC}StartCascade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify({ customAgentSpec: { builtinAgent: { defaultAgent: {} } } })),
      });
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(JSON.parse(fetchCalls[0].bodyText).customAgentSpec.customAgent);
      assert.equal(win.__rpStudioDefaultSwap.getStats().trackedSwappedConvs, 1);

      const req = new Request(`${ORIGIN}${SVC}SendUserCascadeMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cascadeId: 'conv-legacy',
          customAgentSpec: { builtinAgent: { defaultAgent: {} } },
          cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M532' } },
        }),
      });
      await win.fetch(req);
      const leg = JSON.parse(fetchCalls[1].bodyText);
      assert.ok(leg.customAgentSpec.builtinAgent);
      assert.ok(leg.cascadeConfig.plannerConfig.promptSectionCustomizationConfig);
      assert.equal(win.__rpStudioDefaultSwap.getStats().legacyTurns, 1);
      win.__rpStudioDefaultSwap.destroy();
    });

    await check('6. 自定义 agentScript 会话 100% 零误伤', async () => {
      const dev = buildDefaultSwapProfile('dev-core', temp.env);
      const { win, wsSent, setFetchImpl } = createMockWindow();
      setFetchImpl(async () => {
        const obj = { trajectorySummaries: { 'conv-rp-old': { trajectoryMetadata: { agentScript: { name: 'rp-pure' } } } } };
        return { ok: true, status: 200, clone: () => ({ json: async () => obj }), json: async () => obj };
      });
      installDefaultSwapInWindow(win, dev);
      await win.fetch(`${ORIGIN}${SVC}GetAllCascadeTrajectories`, { method: 'POST', body: '{}' });
      await new Promise((r) => setTimeout(r, 15));

      const ws = new win.WebSocket('ws://127.0.0.1:60103/connect-websocket');
      const f1 = wsFrame('r1', 'StartCascade', { agentScriptItem: { name: 'rp-pure' } });
      const f2 = wsFrame('r2', 'SendUserCascadeMessage', { cascadeId: 'conv-rp-old', cascadeConfig: { plannerConfig: {} } });
      ws.send(f1);
      ws.send(f2);
      assert.equal(wsSent[0], f1);
      assert.equal(wsSent[1], f2);
      assert.equal(win.__rpStudioDefaultSwap.getStats().swappedStarts, 0);
      assert.equal(win.__rpStudioDefaultSwap.getStats().legacyTurns, 0);
      win.__rpStudioDefaultSwap.destroy();
    });

    await check('7. 关闭态零改写 + 跨源/非 JSON/损坏帧 Fail-Open', async () => {
      const dev = buildDefaultSwapProfile('dev-core', temp.env);
      const { win, fetchCalls, wsSent } = createMockWindow();
      installDefaultSwapInWindow(win, dev);
      const ws = new win.WebSocket('ws://127.0.0.1:60103/connect-websocket');
      ws.send(wsFrame('x1', 'StartCascade', {}));
      ws.emit(JSON.stringify({ streamId: 'x1', type: 'data', payload: { cascadeId: 'conv-prev' } }));
      win.__rpStudioDefaultSwap.update(null);
      assert.equal(win.__rpStudioDefaultSwap.enabled, false);

      const raw = JSON.stringify({ customAgentSpec: { builtinAgent: { defaultAgent: {} } } });
      await win.fetch(`${ORIGIN}${SVC}StartCascade`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
      assert.equal(fetchCalls[0].bodyText, raw);

      ws.send(wsFrame('x2', 'GetSlashCommands', { cascadeId: 'conv-prev' }));
      assert.ok(JSON.parse(wsSent[1]).payload.cascadeConfig.plannerConfig.planModel);

      await win.fetch(`https://other.example.com${SVC}StartCascade`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
      assert.equal(fetchCalls[1].bodyText, raw);
      await win.fetch(`${ORIGIN}${SVC}StartCascade`, { method: 'POST', headers: { 'Content-Type': 'application/connect+proto' }, body: 'proto' });
      assert.equal(fetchCalls[2].bodyText, 'proto');
      ws.send('{broken');
      assert.equal(wsSent[2], '{broken');
      win.__rpStudioDefaultSwap.destroy();
    });

    console.log(`\nDEFAULT SWAP SELFTEST PASSED: ${passed}/${passed} suites green.`);
  } finally {
    rmSync(temp.root, { recursive: true, force: true });
  }
}

main();
