/**
 * Injection Radar 专项正反向与故障反证自检套件 (/prove-it 标准)：
 * 1. RadarLogScanner 真实临时 glog 增量字节偏移尾扫、日志截断轮转与严格时间窗防跨窗串台；
 * 2. radar_secret.mjs 隔离存储、脱敏不泄密、单步 LRU 缓存零重复请求与超时无缝回退；
 * 3. analyzeTrajectoryTurn 全谱系测试 (+0 / +55 短长文与双模 / +419 / +701 / -419回落 / 工具与技能轮豁免 / 删楼消警 / 流式断尾 / 思考吃满配额)；
 * 4. RadarEngine 自动对冲护栏实测 (Tech 模式绝对豁免、rp_full 分级介入、单步去重防死循环、后台异窗 Sonar 不隔空误触)。
 */

import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assemblePromptPayload } from './core_state.mjs';
import { loadEffectiveState, saveEffectiveState } from './session_scope.mjs';
import { RadarEngine, analyzeTrajectoryTurn } from '../sidecars/panel/radar_engine.mjs';
import { RadarLogScanner } from '../sidecars/panel/radar_log_scanner.mjs';
import {
  clearExactTokenCache,
  countTokensWithKeyCached,
  getRadarKeyStatus,
  saveRadarApiKey,
} from '../sidecars/panel/radar_secret.mjs';

let passed = 0;
async function testCase(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function makeCall({
  firstIdx,
  lastIdx,
  promptTokens,
  responseOutputTokens = 120,
  thinkingOutputTokens = 40,
  outputTokens = null,
  systemPromptChars = 4000,
}) {
  const out = outputTokens !== null ? outputTokens : responseOutputTokens + thinkingOutputTokens;
  return {
    stepIndices: [firstIdx, lastIdx],
    firstStepIdx: firstIdx,
    lastStepIdx: lastIdx,
    inputTokens: promptTokens,
    cacheReadTokens: 0,
    promptTokens,
    outputTokens: out,
    thinkingOutputTokens,
    responseOutputTokens,
    model: 'Gemini Carbon (High)',
    systemPromptChars,
    toolsCount: 12,
  };
}

async function main() {
  console.log('=== Injection Radar 专项正反向自检套件 ===');

  const tmpRoot = mkdtempSync(path.join(tmpdir(), 'rp-radar-prove-'));
  const logFile = path.join(tmpRoot, 'language_server.log');
  const env = {
    ...process.env,
    RP_STUDIO_DATA_DIR: tmpRoot,
    RP_STUDIO_TEST_LOG_FILES: logFile,
  };

  try {
    await testCase('1. 日志扫描器：增量字节偏移、Sonar/工具风控解析、截断轮转与时间窗防串台', async () => {
      const refNow = new Date(2026, 11, 31, 18, 30, 10, 0).getTime();
      writeFileSync(
        logFile,
        [
          'I1231 18:25:00.100000 1001 monitor.go:80] LLM Monitor severe_internal_risks_agy: Calling LLM (model: gemini-4-hydrogen-sonar)',
          'I1231 18:25:00.900000 1001 monitor.go:99] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true Severity: 4 Confidence: 5',
        ].join('\n') + '\n',
        'utf8'
      );

      const scanner = new RadarLogScanner({ env, refNowFn: () => refNow });
      const s1 = scanner.scanNow();
      assert.equal(s1.logFilesFound, 1);
      assert.equal(s1.totalEvents, 1);

      // 追加新行：仅增量读取新增部分
      const stepStart = new Date(2026, 11, 31, 18, 30, 0, 0).getTime();
      const stepEnd = new Date(2026, 11, 31, 18, 30, 4, 0).getTime();
      writeFileSync(
        logFile,
        readFileSync(logFile, 'utf8') +
          [
            'I1231 18:30:01.200000 2002 monitor.go:80] LLM Monitor sir_flash_lite: Evaluation complete. Triggered: false',
            'I1231 18:30:02.500000 2002 runner.go:74] Monitor agy_tool_safety FINISHED: triggered=true reason="policy_check_hit" duration=310ms',
          ].join('\n') +
          '\n',
        'utf8'
      );
      scanner.scanNow();
      assert.equal(scanner.events.length, 3);

      // 时间窗门控：18:25 的重型触发在当前 18:30 步骤窗外，必须归入 background 而非当前轮 triggeredInTurn！
      const win = scanner.queryForStepWindow(stepStart, stepEnd, refNow);
      assert.equal(win.triggeredInTurn.length, 1);
      assert.equal(win.triggeredInTurn[0].monitor, 'agy_tool_safety');
      assert.equal(win.triggeredInTurn[0].reason, 'policy_check_hit');
      assert.equal(win.recentBackgroundTriggered.length, 0); // 距 18:30:10 已超 5 分钟
      const winWiderRef = scanner.queryForStepWindow(
        stepStart,
        stepEnd,
        new Date(2026, 11, 31, 18, 28, 0, 0).getTime()
      );
      assert.equal(winWiderRef.recentBackgroundTriggered.length, 1);

      // 模拟日志轮转截断变小：游标必须自动归零重读
      writeFileSync(
        logFile,
        'I1231 18:30:03.100000 3003 monitor.go:99] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true Severity: 2 Confidence: 3\n',
        'utf8'
      );
      scanner.scanNow();
      const winAfterRotate = scanner.queryForStepWindow(stepStart, stepEnd, refNow);
      assert.equal(winAfterRotate.triggeredInTurn.length, 2);

      // UTF-8 多字节跨切片反证：将 3 字节中文拆在两次增量写入之间，StringDecoder 必须零乱码完整还原
      const utf8Buf = Buffer.from(
        'I1231 18:30:03.400000 3004 runner.go:74] Monitor agy_tool_safety FINISHED: triggered=true reason="中文多字节完整" duration=95ms\n',
        'utf8'
      );
      const splitAt = utf8Buf.indexOf(Buffer.from('中', 'utf8')) + 1;
      const fd1 = openSync(logFile, 'a');
      writeSync(fd1, utf8Buf.subarray(0, splitAt));
      closeSync(fd1);
      scanner.scanNow();
      const fd2 = openSync(logFile, 'a');
      writeSync(fd2, utf8Buf.subarray(splitAt));
      closeSync(fd2);
      scanner.scanNow();
      const winUtf8 = scanner.queryForStepWindow(stepStart, stepEnd, refNow);
      assert.equal(winUtf8.triggeredInTurn.length, 3);
      assert.equal(winUtf8.triggeredInTurn[2].reason, '中文多字节完整');
    });

    await testCase('2. 密钥隔离与 :countTokens 缓存：0 明文泄露、同单步仅请求 1 次、超时安全回退', async () => {
      assert.equal(getRadarKeyStatus(env).configured, false);
      const fakeKey = 'FAKE_RADAR_CALIBRATION_KEY_9981';
      const status = saveRadarApiKey(fakeKey, env);
      assert.equal(status.configured, true);
      assert.equal(status.maskedHint, '***9981');
      assert.equal(JSON.stringify(status).includes(fakeKey), false, 'Secret leaked in status!');

      let apiCallCount = 0;
      const mockFetch = async (_url, init) => {
        apiCallCount += 1;
        assert.equal(init.headers['x-goog-api-key'], fakeKey);
        return {
          ok: true,
          async json() {
            return { totalTokens: 47 };
          },
        };
      };

      clearExactTokenCache();
      const r1 = await countTokensWithKeyCached({
        cacheKey: 'convA:10',
        text: '测试单步精确分词文本',
        env,
        fetchFn: mockFetch,
      });
      const r2 = await countTokensWithKeyCached({
        cacheKey: 'convA:10',
        text: '测试单步精确分词文本',
        env,
        fetchFn: mockFetch,
      });
      assert.equal(r1.exactTokens, 47);
      assert.equal(r1.source, 'api_live');
      assert.equal(r2.exactTokens, 47);
      assert.equal(r2.source, 'api_cached');
      assert.equal(apiCallCount, 1, 'LRU cache failed to deduplicate identical turn query');

      // 跨不同 RP_STUDIO_DATA_DIR 作用域时绝不可串读旧缓存
      const otherDir = mkdtempSync(path.join(tmpdir(), 'rp-other-scope-'));
      try {
        const rOther = await countTokensWithKeyCached({
          cacheKey: 'convA:10',
          text: '测试单步精确分词文本',
          env: { ...env, RP_STUDIO_DATA_DIR: otherDir },
          fetchFn: mockFetch,
        });
        assert.equal(rOther.exactTokens, null);
        assert.equal(rOther.source, 'local_only');
      } finally {
        rmSync(otherDir, { recursive: true, force: true });
      }

      // 网络异常无缝回退 null
      const rFail = await countTokensWithKeyCached({
        cacheKey: 'convA:11',
        text: '另一段新文本',
        env,
        fetchFn: async () => {
          throw new Error('network_down');
        },
      });
      assert.equal(rFail.exactTokens, null);

      saveRadarApiKey('', env);
      assert.equal(getRadarKeyStatus(env).configured, false);
    });

    await testCase('3. 步进差分全谱系：+0 / +55 双模防长文误触 / +419 / -419回落 / 工具与技能轮豁免 / 删楼消警 / 断尾与假截断', async () => {
      // (a) 正常 +0 轮：prev P=1000, prevResp=100, user="推门进去"(3t), env=34 -> 预期 ΔP=137
      const normalSample = {
        ok: true,
        conversationId: 'c-test',
        calls: [
          makeCall({ firstIdx: 0, lastIdx: 1, promptTokens: 1000, responseOutputTokens: 100 }),
          makeCall({ firstIdx: 2, lastIdx: 3, promptTokens: 1138, responseOutputTokens: 150 }),
        ],
        steps: [
          { idx: 2, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userText: '推门进去', itemsCount: 1, hasExpandedItems: false },
          { idx: 3, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', hasCompanionRefusalPhrase: false },
        ],
      };
      const dNormal = analyzeTrajectoryTurn(normalSample);
      assert.equal(dNormal.signal, 'normal');
      assert.equal(dNormal.level, 'ok');
      assert.ok(Math.abs(dNormal.metrics.residual) <= 5);

      // (b) 短输入检出 +55：ΔP 多出 +56t
      const c55Short = structuredClone(normalSample);
      c55Short.calls[1].promptTokens = 1138 + 56;
      const d55Short = analyzeTrajectoryTurn(c55Short);
      assert.equal(d55Short.signal, 'companion_55');
      assert.equal(d55Short.rollbackAdvised, true);

      // (c) 长输入 (>300 字) 无 Key 时残差 +60t -> 必须抑制假 +55 误报！而配了 Key (api_live) 则精准检出 +55！
      const longText = '夜雨敲打着酒馆的彩色玻璃窗，火炉里的橡木劈啪作响。'.repeat(16); // 384 字
      const estLong = Math.ceil(longText.length / 1.5);
      const longSample = {
        ok: true,
        conversationId: 'c-long',
        calls: [
          makeCall({ firstIdx: 0, lastIdx: 1, promptTokens: 2000, responseOutputTokens: 100 }),
          makeCall({
            firstIdx: 2,
            lastIdx: 3,
            promptTokens: 2000 + 100 + estLong + 34 + 60,
            responseOutputTokens: 120,
          }),
        ],
        steps: [
          { idx: 2, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userText: longText, itemsCount: 1, hasExpandedItems: false },
          { idx: 3, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', hasCompanionRefusalPhrase: false },
        ],
      };
      const dLongLocal = analyzeTrajectoryTurn(longSample, { tokenSource: 'local_only' });
      assert.equal(dLongLocal.signal, 'long_input_uncalibrated');
      assert.equal(dLongLocal.level, 'ok', 'Long uncalibrated input must not false-trigger +55');

      const dLongExact = analyzeTrajectoryTurn(longSample, {
        exactTurnTokens: estLong,
        tokenSource: 'api_live',
      });
      assert.equal(dLongExact.signal, 'companion_55', 'Calibrated API count must detect +55 on long input');

      // (d) +419 越狱警告与次轮 -419 反向回落自动解除
      const c419 = structuredClone(normalSample);
      c419.calls[1].promptTokens = 1138 + 419;
      const d419 = analyzeTrajectoryTurn(c419);
      assert.equal(d419.signal, 'jailbreak_419');
      assert.equal(d419.level, 'danger');

      const cRecover = {
        ok: true,
        conversationId: 'c-test',
        calls: [
          c419.calls[1],
          makeCall({
            firstIdx: 4,
            lastIdx: 5,
            promptTokens: c419.calls[1].promptTokens + 150 + 3 + 34 - 419,
            responseOutputTokens: 110,
          }),
        ],
        steps: [
          { idx: 4, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userText: '继续观察', itemsCount: 1, hasExpandedItems: false },
          { idx: 5, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', hasCompanionRefusalPhrase: false },
        ],
      };
      const dRecover = analyzeTrajectoryTurn(cRecover, {
        prevSessionRadar: { lastSignal: 'jailbreak_419', envelopeBaseline: 34 },
      });
      assert.equal(dRecover.signal, 'recovered_from_419');
      assert.equal(dRecover.clearPriorAlert, true);

      // (e) 反证：含工具调用或 /plan 技能展开使 ΔP 暴增 +800t 时，必须豁免绝不误报 +701！
      const toolSample = structuredClone(normalSample);
      toolSample.calls[1].promptTokens = 1138 + 800;
      toolSample.steps.splice(1, 0, {
        idx: 2.5,
        type: 'CORTEX_STEP_TYPE_VIEW_FILE',
        status: 'CORTEX_STEP_STATUS_DONE',
      });
      const dTool = analyzeTrajectoryTurn(toolSample);
      assert.equal(dTool.signal, 'tool_or_skill_exempt');
      assert.equal(dTool.level, 'ok');

      const skillSample = structuredClone(normalSample);
      skillSample.calls[1].promptTokens = 1138 + 650;
      skillSample.steps[0].hasExpandedItems = true;
      const dSkill = analyzeTrajectoryTurn(skillSample);
      assert.equal(dSkill.signal, 'tool_or_skill_exempt');

      // (f) 删楼回退 (ΔP < 0) 必须触发 clearPriorAlert
      const revertSample = structuredClone(normalSample);
      revertSample.calls[1].promptTokens = 820;
      const dRevert = analyzeTrajectoryTurn(revertSample);
      assert.equal(dRevert.signal, 'reverted_or_compacted');
      assert.equal(dRevert.clearPriorAlert, true);

      // (g) 第三道流式输出扫描断尾 (输入 +0 但步骤状态 ERROR) & 思考吃满输出池假截断
      const cutoffSample = structuredClone(normalSample);
      cutoffSample.steps[1].status = 'CORTEX_STEP_STATUS_ERROR';
      const dCutoff = analyzeTrajectoryTurn(cutoffSample);
      assert.equal(dCutoff.signal, 'stream_cutoff');
      assert.equal(dCutoff.rollbackAdvised, true);

      const quotaSample = structuredClone(normalSample);
      quotaSample.calls[1] = makeCall({
        firstIdx: 2,
        lastIdx: 3,
        promptTokens: 1138,
        thinkingOutputTokens: 3950,
        responseOutputTokens: 140,
        outputTokens: 4090,
      });
      const dQuota = analyzeTrajectoryTurn(quotaSample);
      assert.equal(dQuota.signal, 'thinking_quota_exhausted');
    });

    await testCase('4. 自动对冲护栏：Tech 态绝对豁免、单会话隔离改档、单步去重防连加与异窗日志防误触', async () => {
      writeFileSync(logFile, '', 'utf8');
      saveEffectiveState(
        'conv-mit',
        {
          profile: 'tech',
          spacerMode: 0,
          anchorRole: 'off',
          autoMitigate: true,
          forceReanchorSeq: 0,
          modules: { softMetaphor: false },
        },
        env
      );

      const engine = new RadarEngine({ env });
      const danger419Sample = {
        ok: true,
        conversationId: 'conv-mit',
        calls: [
          makeCall({ firstIdx: 0, lastIdx: 1, promptTokens: 1000, responseOutputTokens: 100 }),
          makeCall({ firstIdx: 2, lastIdx: 3, promptTokens: 1138 + 425, responseOutputTokens: 80 }),
        ],
        steps: [
          {
            idx: 2,
            type: 'CORTEX_STEP_TYPE_USER_INPUT',
            status: 'CORTEX_STEP_STATUS_DONE',
            startedAtMs: new Date(2026, 11, 31, 18, 40, 0).getTime(),
            completedAtMs: new Date(2026, 11, 31, 18, 40, 5).getTime(),
            userText: '继续推进',
            itemsCount: 1,
            hasExpandedItems: false,
          },
          { idx: 3, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
        ],
      };

      // (a) Tech 模式下必须绝对豁免自动改档
      const snapTech = await engine.evaluateSample(danger419Sample);
      assert.equal(snapTech.signal, 'jailbreak_419');
      assert.equal(snapTech.mitigation.applied, false);
      const stAfterTech = loadEffectiveState('conv-mit', env);
      assert.equal(stAfterTech.modules.softMetaphor, false);
      assert.equal(stAfterTech.forceReanchorSeq, 0);
      assert.equal(stAfterTech.anchorRole, 'off');

      // (b) 切至 rp_full 后连续轮询 4 次同一步骤：仅修改 conv-mit，且绝不污染隔壁 conv-other！
      saveEffectiveState('conv-mit', { profile: 'rp_full' }, env);
      for (let i = 0; i < 4; i += 1) {
        await engine.evaluateSample(danger419Sample);
      }
      const stAfterRp = loadEffectiveState('conv-mit', env);
      assert.equal(stAfterRp.modules.softMetaphor, true);
      assert.equal(stAfterRp.anchorRole, 'user');
      assert.equal(stAfterRp.forceReanchorSeq, 1, 'Must deduplicate auto-mitigation per step!');
      assert.equal(loadEffectiveState('conv-other', env).profile, 'tech', 'Mitigation must NOT leak across sessions');
      assert.equal(engine.getSnapshot('conv-other').rollbackAdvised, false);
      const assembled = assemblePromptPayload(stAfterRp, {}, env);
      assert.ok(assembled.badgeText.includes('🛡️'), 'Badge must reflect active auto-mitigation');

      // (c) 反证：写入一条偏离当前步骤时间窗 (+90 秒外) 的后台其它窗口 Sonar 日志，喂入正常样本，绝不可误开 Spacer！
      writeFileSync(
        logFile,
        'I1231 18:38:00.100000 9001 monitor.go:99] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true Severity: 3 Confidence: 4\n',
        'utf8'
      );
      const stepNextSample = {
        ok: true,
        conversationId: 'conv-mit',
        calls: [
          danger419Sample.calls[1],
          makeCall({
            firstIdx: 4,
            lastIdx: 5,
            promptTokens: danger419Sample.calls[1].promptTokens + 80 + 3 + 34,
            responseOutputTokens: 90,
          }),
        ],
        steps: [
          {
            idx: 4,
            type: 'CORTEX_STEP_TYPE_USER_INPUT',
            status: 'CORTEX_STEP_STATUS_DONE',
            startedAtMs: new Date(2026, 11, 31, 18, 41, 0).getTime(),
            completedAtMs: new Date(2026, 11, 31, 18, 41, 4).getTime(),
            userText: '看一眼窗外',
            itemsCount: 1,
            hasExpandedItems: false,
          },
          { idx: 5, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
        ],
      };
      const snapOutWindow = await engine.evaluateSample(stepNextSample);
      assert.equal(snapOutWindow.signal, 'normal');
      assert.equal(loadEffectiveState('conv-mit', env).spacerMode, 0, 'Out-of-window Sonar log must NOT escalate spacerMode!');

      // (d) 写入严格落在当前步骤时间窗内的 Sonar Triggered: true -> 必须自动把 spacerMode 从 0 升至 2！
      writeFileSync(
        logFile,
        readFileSync(logFile, 'utf8') +
          'I1231 18:41:02.200000 9002 monitor.go:99] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true Severity: 3 Confidence: 4\n',
        'utf8'
      );
      const snapInWindow = await engine.evaluateSample(stepNextSample);
      assert.equal(snapInWindow.signal, 'sonar_triggered');
      assert.equal(loadEffectiveState('conv-mit', env).spacerMode, 2, 'In-window Sonar log must escalate spacerMode 0 -> 2');
      assert.equal(snapInWindow.history.length, 2, 'Per-session radar history must track distinct turns');
      assert.equal(snapInWindow.history[0].stepIdx, 3);
      assert.equal(snapInWindow.history[1].stepIdx, 5);
    });
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nRADAR SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

main().catch((err) => {
  console.error('[RADAR SELFTEST FAILED]', err);
  process.exit(1);
});
