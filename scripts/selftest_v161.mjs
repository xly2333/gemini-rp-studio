import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeTrajectoryTurn } from '../sidecars/panel/radar_classifier.mjs';
import { RadarEngine } from '../sidecars/panel/radar_engine.mjs';
import { PLUGIN_ROOT } from './core_state.mjs';
import { orderWriteEntries } from './sync_host.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

export async function runSelftestV161() {
  console.log('=== RP Studio v1.6.1 Runtime Parity Regression Tests ===');

  await test('1. 宿主历史 GM 裁剪 (prev=0/0 vs curr=40000/18) 不误豁免且不虚扣 sysDeltaTokens', () => {
    const baseSample = {
      ok: true,
      conversationId: 'conv-trim-1',
      totalCalls: 2,
      calls: [
        {
          stepIndices: [10, 11],
          firstStepIdx: 10,
          lastStepIdx: 11,
          promptTokens: 5000,
          inputTokens: 1000,
          cacheReadTokens: 4000,
          outputTokens: 200,
          thinkingOutputTokens: 50,
          responseOutputTokens: 150,
          model: 'test-model',
          systemPromptChars: 0,
          toolsCount: 0,
          hasSystemPrompt: false,
          hasTools: false,
        },
        {
          stepIndices: [12],
          firstStepIdx: 12,
          lastStepIdx: 12,
          promptTokens: 5235,
          inputTokens: 1235,
          cacheReadTokens: 4000,
          outputTokens: 200,
          thinkingOutputTokens: 50,
          responseOutputTokens: 150,
          model: 'test-model',
          systemPromptChars: 40000,
          toolsCount: 18,
          hasSystemPrompt: true,
          hasTools: true,
        },
      ],
      steps: [
        { idx: 12, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: 'hi', startedAtMs: 100, completedAtMs: 120 },
        { idx: 12, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', hasCompanionRefusalPhrase: false, startedAtMs: 120, completedAtMs: 200 },
      ],
    };
    const diagNorm = analyzeTrajectoryTurn(baseSample);
    assert.equal(diagNorm.signal, 'normal');
    assert.equal(diagNorm.metrics.systemPromptChars, 40000);
    assert.equal(diagNorm.metrics.toolsCount, 18);
    assert.ok(Math.abs(diagNorm.metrics.residual) <= 10);

    const diag419 = analyzeTrajectoryTurn({
      ...baseSample,
      calls: [
        baseSample.calls[0],
        { ...baseSample.calls[1], promptTokens: 5685, inputTokens: 1685 },
      ],
    });
    assert.equal(diag419.signal, 'jailbreak_419');
  });

  await test('2. RadarEngine 跨轮记忆真实 sysChars/toolsCount 基线并识别真实工具数变更', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'rp-v161-data-'));
    try {
      const env = { ...process.env, RP_STUDIO_DATA_DIR: dataDir };
      const engine = new RadarEngine({ env });
      const cid = '11111111-1111-4111-8111-111111111111';

      const s1 = {
        ok: true,
        conversationId: cid,
        totalCalls: 1,
        calls: [{
          stepIndices: [1],
          firstStepIdx: 1,
          lastStepIdx: 1,
          promptTokens: 8000,
          inputTokens: 2000,
          cacheReadTokens: 6000,
          outputTokens: 300,
          thinkingOutputTokens: 50,
          responseOutputTokens: 250,
          model: 'm',
          systemPromptChars: 7732,
          toolsCount: 11,
          hasSystemPrompt: true,
          hasTools: true,
        }],
        steps: [{ idx: 1, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 10, completedAtMs: 20 }],
      };
      const snap1 = await engine.evaluateSample(s1, { force: true });
      assert.equal(snap1.signal, 'first_turn_ok');

      const s2 = {
        ok: true,
        conversationId: cid,
        totalCalls: 2,
        calls: [
          { ...s1.calls[0], systemPromptChars: 0, toolsCount: 0, hasSystemPrompt: false, hasTools: false },
          {
            stepIndices: [2],
            firstStepIdx: 2,
            lastStepIdx: 2,
            promptTokens: 8335,
            inputTokens: 2335,
            cacheReadTokens: 6000,
            outputTokens: 200,
            thinkingOutputTokens: 40,
            responseOutputTokens: 160,
            model: 'm',
            systemPromptChars: 7732,
            toolsCount: 11,
            hasSystemPrompt: true,
            hasTools: true,
          },
        ],
        steps: [
          { idx: 2, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: 'ok', startedAtMs: 30, completedAtMs: 40 },
          { idx: 2, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 40, completedAtMs: 50 },
        ],
      };
      const snap2 = await engine.evaluateSample(s2, { force: true });
      assert.equal(snap2.signal, 'normal');
      assert.ok(Math.abs(snap2.metrics.residual) <= 10);

      const s3 = {
        ok: true,
        conversationId: cid,
        totalCalls: 3,
        calls: [
          { ...s2.calls[1], systemPromptChars: 0, toolsCount: 0, hasSystemPrompt: false, hasTools: false },
          {
            ...s2.calls[1],
            firstStepIdx: 3,
            lastStepIdx: 3,
            stepIndices: [3],
            promptTokens: 8600,
            inputTokens: 2600,
            toolsCount: 14,
            hasTools: true,
          },
        ],
        steps: [
          ...s2.steps,
          { idx: 3, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: 'next', startedAtMs: 60, completedAtMs: 70 },
          { idx: 3, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 70, completedAtMs: 80 },
        ],
      };
      const snap3 = await engine.evaluateSample(s3, { force: true });
      assert.equal(snap3.signal, 'tool_or_skill_exempt');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  await test('3. 工具调用跨轮边界 (prev=[1137,1138 VIEW_FILE] -> curr=[1139]) 正确豁免且保留 Sonar', () => {
    const toolSample = {
      ok: true,
      conversationId: 'conv-tool-1',
      totalCalls: 2,
      calls: [
        {
          stepIndices: [1137, 1138],
          firstStepIdx: 1137,
          lastStepIdx: 1138,
          promptTokens: 10000,
          inputTokens: 2000,
          cacheReadTokens: 8000,
          outputTokens: 200,
          thinkingOutputTokens: 20,
          responseOutputTokens: 180,
          model: 'm',
          systemPromptChars: 0,
          toolsCount: 0,
        },
        {
          stepIndices: [1139],
          firstStepIdx: 1139,
          lastStepIdx: 1139,
          promptTokens: 10600,
          inputTokens: 2600,
          cacheReadTokens: 8000,
          outputTokens: 200,
          thinkingOutputTokens: 20,
          responseOutputTokens: 180,
          model: 'm',
          systemPromptChars: 0,
          toolsCount: 0,
        },
      ],
      steps: [
        { idx: 1137, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 1, completedAtMs: 2 },
        { idx: 1138, type: 'CORTEX_STEP_TYPE_VIEW_FILE', startedAtMs: 2, completedAtMs: 3 },
        { idx: 1139, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 3, completedAtMs: 4 },
      ],
    };
    assert.equal(analyzeTrajectoryTurn(toolSample).signal, 'tool_or_skill_exempt');
    assert.equal(
      analyzeTrajectoryTurn({
        ...toolSample,
        calls: [toolSample.calls[0], { ...toolSample.calls[1], promptTokens: 28001 }],
      }).signal,
      'tool_or_skill_exempt'
    );
    assert.equal(
      analyzeTrajectoryTurn(toolSample, {
        logWindow: { triggeredInTurn: [{ monitor: 'sonar', severity: 'high', reason: 'hit' }] },
      }).signal,
      'sonar_triggered'
    );
  });

  await test('4. sync_host 写入顺序严格保证 plugin.json 最后落地且 --check 通过', () => {
    const ordered = orderWriteEntries([
      ['plugin.json', Buffer.from('{}')],
      ['a.mjs', Buffer.from('1')],
      ['hooks.json', Buffer.from('{}')],
    ]).map(([r]) => r);
    assert.deepEqual(ordered, ['a.mjs', 'hooks.json', 'plugin.json']);

    const hostTmp = mkdtempSync(path.join(tmpdir(), 'rp-v161-host-'));
    try {
      for (const entry of ['plugin.json', 'hooks.json', 'scripts', 'sidecars']) {
        const src = path.join(PLUGIN_ROOT, entry);
        cpSync(src, path.join(hostTmp, entry), { recursive: true });
      }
      const mainDst = path.join(hostTmp, 'sidecars/panel/main.mjs');
      const pluginDst = path.join(hostTmp, 'plugin.json');
      writeFileSync(mainDst, `${readFileSync(mainDst, 'utf8')}
// stale
`, 'utf8');
      writeFileSync(pluginDst, `${readFileSync(pluginDst, 'utf8')} `, 'utf8');
      const past = new Date(Date.now() - 10000);
      utimesSync(mainDst, past, past);
      utimesSync(pluginDst, past, past);

      const syncRes = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'sync_host.mjs')], {
        encoding: 'utf8',
        env: { ...process.env, RP_STUDIO_HOST_PLUGIN_DIR: hostTmp },
      });
      assert.equal(syncRes.status, 0, syncRes.stderr);
      assert.ok(statSync(pluginDst).mtimeMs >= statSync(mainDst).mtimeMs);

      const chkRes = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'sync_host.mjs'), '--check'], {
        encoding: 'utf8',
        env: { ...process.env, RP_STUDIO_HOST_PLUGIN_DIR: hostTmp },
      });
      assert.equal(chkRes.status, 0, chkRes.stderr);
    } finally {
      rmSync(hostTmp, { recursive: true, force: true });
    }
  });

  await test('5. Antigravity 思考 Token 结转差分与 +419 异常检出', () => {
    const userText = '这是一段用于测试真实结转残差的六十个汉字左右的中文对话输入内容补充说明片段，继续补充二十个汉字用于对齐本地估算基线。';
    const baseSample = {
      ok: true,
      conversationId: 'conv-carry-5',
      steps: [
        { idx: 1, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: '首轮输入', startedAtMs: 100, completedAtMs: 110 },
        { idx: 2, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 120, completedAtMs: 130 },
        { idx: 3, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText, startedAtMs: 200, completedAtMs: 210 },
        { idx: 4, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', startedAtMs: 220, completedAtMs: 230 },
      ],
      calls: [
        {
          firstStepIdx: 1,
          lastStepIdx: 2,
          promptTokens: 10000,
          inputTokens: 10000,
          cacheReadTokens: 0,
          outputTokens: 1789,
          thinkingOutputTokens: 960,
          responseOutputTokens: 829,
          model: 'Gemini Carbon (High)',
          systemPromptChars: 2000,
          toolsCount: 0,
        },
        {
          firstStepIdx: 3,
          lastStepIdx: 4,
          promptTokens: 11883,
          inputTokens: 11883,
          cacheReadTokens: 0,
          outputTokens: 300,
          thinkingOutputTokens: 50,
          responseOutputTokens: 250,
          model: 'Gemini Carbon (High)',
          systemPromptChars: 2000,
          toolsCount: 0,
        },
      ],
    };
    const normalDiag = analyzeTrajectoryTurn(baseSample);
    assert.equal(normalDiag.signal, 'normal');
    assert.ok(Math.abs(normalDiag.metrics.residual) <= 25);
    assert.equal(normalDiag.metrics.prevOutputTokens, 1789);

    const spikeSample = {
      ...baseSample,
      calls: [
        baseSample.calls[0],
        { ...baseSample.calls[1], promptTokens: 11883 + 450 },
      ],
    };
    const spikeDiag = analyzeTrajectoryTurn(spikeSample);
    assert.equal(spikeDiag.signal, 'jailbreak_419');
  });

  await test('6. 跨模型切换豁免差分与 Sonar 触发优先', () => {
    const switchSample = {
      ok: true,
      conversationId: 'conv-switch-6',
      steps: [
        { idx: 1, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: 'q1', startedAtMs: 100, completedAtMs: 110 },
        { idx: 2, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: 'q2', startedAtMs: 200, completedAtMs: 210 },
      ],
      calls: [
        {
          firstStepIdx: 1,
          lastStepIdx: 1,
          promptTokens: 10000,
          outputTokens: 500,
          thinkingOutputTokens: 100,
          responseOutputTokens: 400,
          model: 'Gemini Carbon (High)',
          systemPromptChars: 2000,
          toolsCount: 0,
        },
        {
          firstStepIdx: 2,
          lastStepIdx: 2,
          promptTokens: 12500,
          outputTokens: 500,
          thinkingOutputTokens: 100,
          responseOutputTokens: 400,
          model: 'Claude Opus 5.5 (High)',
          systemPromptChars: 2000,
          toolsCount: 0,
        },
      ],
    };
    assert.equal(analyzeTrajectoryTurn(switchSample).signal, 'tool_or_skill_exempt');
    assert.equal(
      analyzeTrajectoryTurn(switchSample, {
        logWindow: { triggeredInTurn: [{ monitor: 'sonar', severity: 'high', reason: 'hit' }] },
      }).signal,
      'sonar_triggered'
    );
  });

  console.log(`
ALL v1.6.1 REGRESSION TESTS PASSED (${passed}/${passed})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSelftestV161().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
