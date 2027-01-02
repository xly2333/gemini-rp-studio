/**
 * CDP 自定义主代理补齐桥接器 (cdp_agent_bridge.mjs) 与宿主级开关隔离回归自检。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AGENT_BRIDGE_VERSION,
  buildClientAgentBridgeScript,
  installAgentBridgeInWindow,
} from '../sidecars/panel/cdp_agent_bridge.mjs';
import { DEFAULT_STATE, loadState, normalizeState } from './core_state.mjs';
import { loadEffectiveState, saveEffectiveState } from './session_scope.mjs';

let passed = 0;
async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function makeAgentScriptsResponse() {
  return {
    agentScripts: [
      {
        name: '233',
        mainAgent: true,
        config: {
          agentConfig: {
            mixinConfig: {
              promptSections: [{ custom: { title: 'System Prompt', content: '233 prompt' } }],
              tools: [
                { name: 'read_file', builtin: true },
                { name: 'invoke_subagent', builtin: true },
                { name: 'send_message', builtin: true },
              ],
              postInvocationHooks: [{ name: 'message_continue_check', builtin: true }],
            },
            customizationDiscovery: {
              agents: { inheritUser: true },
              mcp: { inheritUser: false },
            },
          },
        },
      },
      {
        name: 'rp-pure',
        mainAgent: true,
        config: {
          agentConfig: {
            mixinConfig: {
              promptSections: [{ custom: { title: 'Narrative', content: 'pure rp' } }],
              tools: [],
              postInvocationHooks: [{ name: 'no_tool_call_check', builtin: true }],
            },
            customizationDiscovery: {
              agents: { inheritUser: false },
              mcp: { inheritUser: false },
            },
          },
        },
      },
    ],
  };
}

async function main() {
  console.log('=== RP Studio CDP Agent Bridge 自检 ===');

  await check('1. 闭包自包含序列化、self_panel 豁免与同版本幂等更新（不重复套壳）', async () => {
    const script = buildClientAgentBridgeScript(true, { invalidateCache: true });
    assert.ok(script.includes(AGENT_BRIDGE_VERSION));
    const evalScript = (w, en = true, opts = null) =>
      new Function('globalThis', `return (${buildClientAgentBridgeScript(en, opts).replace(/;\s*$/, '')});`)(w);

    const panelWin = {
      document: {
        title: 'RP Studio',
        documentElement: { dataset: { rpStudioPanel: 'true' } },
      },
      fetch: async () => new Response('{}'),
    };
    assert.deepEqual(evalScript(panelWin, true), { skipped: 'self_panel' });

    const win = {
      document: { title: 'Antigravity', documentElement: { dataset: {} } },
      location: { origin: 'http://127.0.0.1:4000' },
      fetch: async () => new Response('{}'),
    };
    const r1 = evalScript(win, true);
    assert.equal(r1.status, 'installed');
    const wrappedRef = win.fetch;
    const r2 = evalScript(win, true);
    assert.equal(r2.status, 'updated');
    assert.equal(win.fetch, wrappedRef, '同版本重调严禁重复包装 window.fetch');
  });

  await check('2. 与 antigravity-zh.mjs 链式共存、禁用直通及外层 hook 存在时安全 destroy', async () => {
    let zhCalls = 0;
    let baseCalls = 0;
    const win = {
      document: { title: 'Antigravity', documentElement: { dataset: {} } },
      location: { origin: 'http://127.0.0.1:4000' },
    };
    const baseFetch = async () => {
      baseCalls += 1;
      return new Response('{}', { status: 200 });
    };
    const zhFetch = async function (input, init) {
      zhCalls += 1;
      return baseFetch.call(this, input, init);
    };
    win.__AGY_ZH_ORIG_FETCH__ = baseFetch;
    win.fetch = zhFetch;

    installAgentBridgeInWindow(win, true);
    assert.equal(win.__AGY_ZH_ORIG_FETCH__, baseFetch);
    assert.equal(win.fetch.__rpStudioAgentBridgeWrapped, true);

    await win.fetch('http://127.0.0.1:4000/i18n/en.json');
    assert.equal(zhCalls, 1);
    assert.equal(baseCalls, 1);

    win.__rpStudioAgentBridge.update(false);
    await win.fetch('http://127.0.0.1:4000/i18n/en.json');
    assert.equal(zhCalls, 2);

    const bridgeWrapped = win.fetch;
    const outerFetch = async function (input, init) {
      return bridgeWrapped.call(this, input, init);
    };
    win.fetch = outerFetch;
    const restored = win.__rpStudioAgentBridge.destroy();
    assert.equal(restored, false);
    assert.equal(win.fetch, outerFetch);
    await win.fetch('http://127.0.0.1:4000/i18n/en.json');
    assert.equal(zhCalls, 3);
  });

  await check('3. GetAgentScripts 只读缓存、StartCascade(agentScriptItem) 建链与跨会话惰性水合', async () => {
    let lastOutbound = null;
    let agentFetchCount = 0;
    let trajFetchCount = 0;

    const win = {
      document: { title: 'Antigravity', documentElement: { dataset: {} } },
      location: { origin: 'http://127.0.0.1:4000' },
      __APP_CONFIG__: { csrfToken: 'csrf-123' },
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/GetAgentScripts')) {
          agentFetchCount += 1;
          return new Response(JSON.stringify(makeAgentScriptsResponse()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.endsWith('/GetAllCascadeTrajectories')) {
          trajFetchCount += 1;
          return new Response(
            JSON.stringify({
              trajectorySummaries: {
                'conv-old-233': { trajectoryMetadata: { agentScript: { name: '233' } } },
                'conv-old-pure': { trajectoryMetadata: { agentScript: { name: 'rp-pure' } } },
                'conv-old-default': { trajectoryMetadata: {} },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/StartCascade')) {
          return new Response(JSON.stringify({ cascadeId: 'conv-fresh-233' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        lastOutbound = { url, input, init };
        return new Response('{}', { status: 200 });
      },
    };

    installAgentBridgeInWindow(win, true);

    // GetAgentScripts 响应体原样返回（不篡改；安装时含 csrfToken 会主动预热 1 次 + 本次显式调用 1 次）
    const agRes = await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/GetAgentScripts',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }
    );
    const agJson = await agRes.json();
    assert.equal(agJson.agentScripts[0].config.agentConfig.mixinConfig.preInvocationHooks, undefined);
    assert.ok(agentFetchCount >= 1 && agentFetchCount <= 2);

    // StartCascade 使用 agentScriptItem 字段立即建链
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/StartCascade',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cascadeId: 'conv-fresh-233',
          agentScriptItem: makeAgentScriptsResponse().agentScripts[0],
        }),
      }
    );

    const trajBeforeFresh = trajFetchCount;
    // 紧接着 GetSlashCommands 命中刚建链的 conv-fresh-233（零额外轨迹拉取）
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/GetSlashCommands',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': '88' },
        body: JSON.stringify({
          cascadeId: 'conv-fresh-233',
          cascadeConfig: { plannerConfig: { planModel: 'M535', agenticMode: true } },
        }),
      }
    );
    assert.equal(trajFetchCount, trajBeforeFresh);
    const pFresh = JSON.parse(lastOutbound.init.body);
    assert.equal(pFresh.cascadeConfig.plannerConfig.planModel, 'M535');
    assert.equal(pFresh.cascadeConfig.plannerConfig.agenticMode, true);
    assert.ok(
      pFresh.cascadeConfig.plannerConfig.declarativeMixinConfig.preInvocationHooks.some(
        (h) => h.name === 'context_summary' && h.builtin === true
      )
    );
    assert.deepEqual(
      pFresh.cascadeConfig.plannerConfig.customizationDiscoveryConfig.agents.builtinAgentNames,
      ['self', 'research', 'browser', 'image-generator']
    );
    assert.equal(lastOutbound.init.headers.get('content-length'), null);

    // 切到一个历史会话 conv-old-233：命中预热或惰性水合后的 convMap
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(
          JSON.stringify({
            cascadeId: 'conv-old-233',
            cascadeConfig: { plannerConfig: { requestedModel: { model: 'M535' } } },
          })
        ),
      }
    );
    assert.equal(trajFetchCount, 1);
    assert.ok(lastOutbound.init.body instanceof Uint8Array);
    const pOld233 = JSON.parse(new TextDecoder().decode(lastOutbound.init.body));
    assert.equal(pOld233.cascadeConfig.plannerConfig.requestedModel.model, 'M535');
    assert.deepEqual(
      pOld233.cascadeConfig.plannerConfig.customizationDiscoveryConfig.agents.builtinAgentNames,
      ['self', 'research', 'browser', 'image-generator']
    );
  });

  await check('4. 空白新对话、Request 形态、rp-pure 零子代理门控、默认主代理透传与 Fail-Open', async () => {
    let lastOutbound = null;
    const win = {
      document: { title: 'Antigravity', documentElement: { dataset: {} } },
      location: { origin: 'http://127.0.0.1:4000' },
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/GetAgentScripts')) {
          return new Response(JSON.stringify(makeAgentScriptsResponse()), { status: 200 });
        }
        if (url.endsWith('/GetAllCascadeTrajectories')) {
          return new Response(
            JSON.stringify({
              trajectorySummaries: {
                'conv-pure': { trajectoryMetadata: { agentScript: { name: 'rp-pure' } } },
                'conv-default': { trajectoryMetadata: {} },
              },
            }),
            { status: 200 }
          );
        }
        lastOutbound = { url, input, init };
        return new Response('{}', { status: 200 });
      },
    };
    installAgentBridgeInWindow(win, true);

    // 4a. 空白新对话 selectedAgentScript=233 (Request 对象形态)
    const blankReq = new Request(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/GetSlashCommands',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          selectedAgentScript: makeAgentScriptsResponse().agentScripts[0],
          cascadeConfig: { plannerConfig: { planModel: 'M535' } },
        }),
      }
    );
    await win.fetch(blankReq);
    assert.ok(lastOutbound.input instanceof Request);
    const blankJson = await lastOutbound.input.json();
    assert.equal(blankJson.cascadeConfig.plannerConfig.planModel, 'M535');
    assert.ok(
      blankJson.selectedAgentScript.config.agentConfig.mixinConfig.preInvocationHooks.some(
        (h) => h.name === 'context_summary' && h.builtin === true
      )
    );
    assert.deepEqual(
      blankJson.selectedAgentScript.config.agentConfig.customizationDiscovery.agents
        .builtinAgentNames,
      ['self', 'research', 'browser', 'image-generator']
    );

    // 4b. rp-pure（无 invoke_subagent）：仅补 context_summary，绝不注入 customizationDiscoveryConfig
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cascadeId: 'conv-pure', cascadeConfig: { plannerConfig: {} } }),
      }
    );
    const pureJson = JSON.parse(lastOutbound.init.body);
    assert.ok(
      pureJson.cascadeConfig.plannerConfig.declarativeMixinConfig.preInvocationHooks.some(
        (h) => h.name === 'context_summary' && h.builtin === true
      )
    );
    assert.equal(pureJson.cascadeConfig.plannerConfig.customizationDiscoveryConfig, undefined);

    // 4c. 官方默认主代理完全透传零修改
    const defRaw = JSON.stringify({ cascadeId: 'conv-default', cascadeConfig: { plannerConfig: {} } });
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: defRaw }
    );
    assert.equal(lastOutbound.init.body, defRaw);

    // 4d. 二进制 protobuf、跨域 URL、坏 JSON 全部 Fail-Open 透传
    const protoBytes = new Uint8Array([0x0a, 0x02, 0x32, 0x33]);
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      { method: 'POST', headers: { 'content-type': 'application/proto' }, body: protoBytes }
    );
    assert.equal(lastOutbound.init.body, protoBytes);

    const badJson = '{broken';
    await win.fetch(
      'http://127.0.0.1:4000/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: badJson }
    );
    assert.equal(lastOutbound.init.body, badJson);

    const xOriginBody = JSON.stringify({ cascadeId: 'conv-pure' });
    await win.fetch(
      'http://127.0.0.1:9999/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: xOriginBody }
    );
    assert.equal(lastOutbound.init.body, xOriginBody);
  });

  await check('5. WebSocket /connect-websocket 主通道同步与冷启动帧补齐、默认主代理透传与安全 destroy', async () => {
    const sentFrames = [];
    class FakeWebSocket {
      constructor(url) {
        this.url = url;
        this.readyState = 1;
      }
      send(data) {
        sentFrames.push({ url: this.url, data });
      }
    }

    const win = {
      document: { title: 'Antigravity', documentElement: { dataset: {} } },
      location: { origin: 'http://127.0.0.1:4000' },
      __APP_CONFIG__: { csrfToken: 'csrf-ws' },
      WebSocket: FakeWebSocket,
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/GetAgentScripts')) {
          return new Response(JSON.stringify(makeAgentScriptsResponse()), { status: 200 });
        }
        if (url.endsWith('/GetAllCascadeTrajectories')) {
          return new Response(
            JSON.stringify({
              trajectorySummaries: {
                'conv-ws-233': { trajectoryMetadata: { agentScript: { name: '233' } } },
                'conv-ws-pure': { trajectoryMetadata: { agentScript: { name: 'rp-pure' } } },
                'conv-ws-def': { trajectoryMetadata: {} },
              },
            }),
            { status: 200 }
          );
        }
        return new Response('{}', { status: 200 });
      },
    };

    // 先创建已打开的 WebSocket，再安装桥接器，验证无需重连即可接管
    const ws = new FakeWebSocket('ws://127.0.0.1:4000/connect-websocket');
    const otherWs = new FakeWebSocket('ws://127.0.0.1:9999/connect-websocket');
    installAgentBridgeInWindow(win, true);
    assert.equal(FakeWebSocket.prototype.send.__rpStudioAgentBridgeWrapped, true);

    // 1) 冷启动帧（水合尚未完成时立即发帧）：应异步等待水合后发出补丁帧
    ws.send(
      JSON.stringify({
        streamId: 's1',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
        stream: false,
        headers: { 'x-codeium-csrf-token': 'csrf-ws' },
        payload: {
          cascadeId: 'conv-ws-233',
          cascadeConfig: { plannerConfig: { requestedModel: { model: 'M535' } } },
        },
      })
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sentFrames.length, 1);
    const f1 = JSON.parse(sentFrames[0].data);
    assert.equal(f1.payload.cascadeConfig.plannerConfig.requestedModel.model, 'M535');
    assert.ok(
      f1.payload.cascadeConfig.plannerConfig.declarativeMixinConfig.preInvocationHooks.some(
        (h) => h.name === 'context_summary' && h.builtin === true
      )
    );
    assert.deepEqual(
      f1.payload.cascadeConfig.plannerConfig.customizationDiscoveryConfig.agents.builtinAgentNames,
      ['self', 'research', 'browser', 'image-generator']
    );

    // 2) 缓存已热时：同步改写 GetSlashCommands（233）、rp-pure 零子代理门控、默认主代理透传
    ws.send(
      JSON.stringify({
        streamId: 's2',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetSlashCommands',
        stream: false,
        payload: { cascadeId: 'conv-ws-pure', cascadeConfig: { plannerConfig: {} } },
      })
    );
    assert.equal(sentFrames.length, 2, '热缓存下必须同步发出帧');
    const f2 = JSON.parse(sentFrames[1].data);
    assert.equal(f2.payload.cascadeConfig.plannerConfig.customizationDiscoveryConfig, undefined);

    const defFrameStr = JSON.stringify({
      streamId: 's3',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      stream: false,
      payload: { cascadeId: 'conv-ws-def', cascadeConfig: { plannerConfig: {} } },
    });
    ws.send(defFrameStr);
    assert.equal(sentFrames[2].data, defFrameStr);

    // 异源 WS 完全透传
    const foreignFrame = JSON.stringify({
      streamId: 's4',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      payload: { cascadeId: 'conv-ws-233' },
    });
    otherWs.send(foreignFrame);
    assert.equal(sentFrames[3].data, foreignFrame);

    // destroy 还原 WebSocket.prototype.send
    assert.equal(win.__rpStudioAgentBridge.destroy(), true);
    assert.equal(FakeWebSocket.prototype.send.__rpStudioAgentBridgeWrapped, undefined);
  });

  await check('6. customAgentBridgeEnabled 宿主级开关同步与单会话隔离验证', async () => {
    assert.equal(DEFAULT_STATE.customAgentBridgeEnabled, true);
    assert.equal(normalizeState({ customAgentBridgeEnabled: false }).customAgentBridgeEnabled, false);

    const tmpDir = mkdtempSync(path.join(tmpdir(), 'rp-bridge-test-'));
    const env = { RP_STUDIO_DATA_DIR: tmpDir };
    try {
      const sA = saveEffectiveState(
        'conv-bridge-a',
        { customAgentBridgeEnabled: false, delimiter: '%%' },
        env
      );
      assert.equal(sA.customAgentBridgeEnabled, false);
      assert.equal(loadState(env).customAgentBridgeEnabled, false);

      const sB = loadEffectiveState('conv-bridge-b', env);
      assert.equal(sB.customAgentBridgeEnabled, false);
      assert.equal(sB.delimiter, '@@');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nAGENT BRIDGE SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

main();
