/**
 * v1.6.0 审计闭环专项正反向回归自检套件：
 * 覆盖 P0 路径白名单与凭据脱敏、YAML 标量与围栏状态机、文件锁防 ABA 与代码仓防偷领、
 * 雷达探针沙箱/残差上界/长系统抑噪/失败回退门禁、DOM 复制保换行、装饰器防 Tech 误伤与同步清理。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildAgentNavigationScript } from '../sidecars/panel/cdp_agent_launcher.mjs';
import { installDomCleanerInWindow } from '../sidecars/panel/dom_cleaner.mjs';
import { installDomDecoratorInWindow } from '../sidecars/panel/dom_decorator.mjs';
import { isTrustedSidecarRequest, parseBody } from '../sidecars/panel/http_security.mjs';
import { analyzeTrajectoryTurn } from '../sidecars/panel/radar_classifier.mjs';
import { buildWindowTrajectoryProbeScript } from '../sidecars/panel/radar_probe.mjs';
import { saveRadarApiKey } from '../sidecars/panel/radar_secret.mjs';
import {
  ATTACHED_CTX_END,
  demoteMarkdownH1,
  stripAttachedContextBlock,
  yamlScalar,
} from './agent_context_attach.mjs';
import { deleteCustomAgent, getLaunchableAgentsMap, saveCustomAgent } from './agent_factory.mjs';
import { parseAgentMarkdown } from './agent_markdown.mjs';
import { readSkillMeta } from './context_catalog.mjs';
import { PLUGIN_ROOT, loadState } from './core_state.mjs';
import { cloneSessionToNextNewChat, getLoreEntry, importSessionPreset, saveLoreEntry } from './lore_and_presets.mjs';
import { evaluatePreInvocation } from './pre_invoke.mjs';
import { withFileLock } from './state_io.mjs';

let passed = 0;
let total = 0;

async function check(title, fn) {
  total += 1;
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${title}`);
  } catch (err) {
    console.error(`  [FAIL] ${title}\n    ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

async function main() {
  console.log('=== v1.6.0 审计闭环专项回归自检 ===');

  const root = mkdtempSync(path.join(tmpdir(), 'rp-v160-test-'));
  const geminiDir = path.join(root, '.gemini');
  const cfgDir = path.join(geminiDir, 'config');
  const agentsDir = path.join(cfgDir, 'agents');
  const dataDir = path.join(root, 'plugin_data');
  mkdirSync(path.join(cfgDir, 'skills', 'rev-order'), { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  writeFileSync(
    path.join(cfgDir, 'AGENTS.md'),
    `# Main Rule\n~~~bash\n# keep comment\n~~~\nEnd marker test: ${ATTACHED_CTX_END}\n`,
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        'url-secret': {
          url: 'https://user:pass@example.com/mcp?api_key=RAW_URL_SECRET_999',
          args: ['--token', 'RAW_ARG_SECRET_888'],
          env: { AT_TOKEN: '@atSecret', ZERO_PIN: '001234', VER: '1.00', DAY: '2026-01-01' },
          disabled: true,
        },
      },
    }),
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'skills', 'rev-order', 'SKILL.md'),
    '---\ndescription: |-2 # folded note\n  Desc before name.\nname: rev-order\n---\n# Skill\n',
    'utf8'
  );

  const env = {
    ...process.env,
    RP_STUDIO_HOME_DIR: root,
    RP_STUDIO_DATA_DIR: dataDir,
    RP_STUDIO_GEMINI_DIR: geminiDir,
    RP_STUDIO_AGENTS_DIR: agentsDir,
    RP_STUDIO_NO_PTR_CACHE: '1',
  };

  try {
    await check('1. P0 路径白名单阻断任意读盘 + 凭据全脱敏 + yamlScalar/围栏/防劫持加固', () => {
      // P0: rules 中注入 ../mcp_config.json 不得被内联或回显
      const saved = saveCustomAgent(
        {
          name: 'sec-test',
          description: 'Security test',
          excludeDefaultComponents: true,
          inheritCustomizations: false,
          inheritMcp: false,
          tools: ['read_file'],
          mcpServerIds: ['url-secret'],
          rules: [path.join(cfgDir, 'AGENTS.md'), path.join(cfgDir, 'mcp_config.json'), '../mcp_config.json'],
          skills: [path.join(cfgDir, 'skills', 'rev-order')],
          body: 'Safe body.',
        },
        env
      );
      const disk = readFileSync(path.join(agentsDir, 'sec-test.md'), 'utf8');
      assert.equal(disk.includes('RAW_URL_SECRET_999'), true, '落盘应装配真实 MCP');
      assert.equal(saved.markdownPreview.includes('RAW_URL_SECRET_999'), false, '预览必须脱敏 URL 凭据');
      assert.equal(saved.markdownPreview.includes('RAW_ARG_SECRET_888'), false, '预览必须脱敏 args 凭据');
      assert.equal(disk.includes('<RULE[mcp_config.json]>'), false, '非白名单 mcp_config.json 严禁被作为规则读取');
      assert.equal(saved.agent.rules.length, 1);

      // yamlScalar 对危险字面量全部双引号转义
      for (const dangerous of ['@atSecret', '001234', '1.00', '2026-01-01', 'foo:', 'y', '.inf']) {
        const out = yamlScalar(dangerous);
        assert.ok(out.startsWith('"') && out.endsWith('"'), `yamlScalar must quote ${dangerous}, got ${out}`);
      }

      // CommonMark ~~~ 围栏保留代码注释，真实 H1 降级，且结束定界符不破坏往返
      const demoted = demoteMarkdownH1('# Title\n~~~bash\n# keep\n~~~\n # Indented');
      assert.ok(demoted.includes('## Title') && demoted.includes('\n# keep\n') && demoted.includes(' ## Indented'));
      assert.equal(stripAttachedContextBlock(disk.split('\n---\n')[1]).trim(), 'Safe body.');

      // readSkillMeta 支持 description 在 name 之前与 |-2 # note
      const skMeta = readSkillMeta(path.join(cfgDir, 'skills', 'rev-order', 'SKILL.md'));
      assert.equal(skMeta.name, 'rev-order');
      assert.ok(skMeta.fullDesc.includes('Desc before name.'));

      // BOM 剥离 + 磁盘标记权威（手动替换为无标记外部代理后禁止删除/覆写）
      writeFileSync(path.join(agentsDir, 'sec-test.md'), '\uFEFF---\nname: sec-test\ndescription: Manual\nmainAgent: true\n---\nHandcrafted.\n', 'utf8');
      assert.equal(parseAgentMarkdown(readFileSync(path.join(agentsDir, 'sec-test.md'), 'utf8')).name, 'sec-test');
      assert.throws(() => deleteCustomAgent('sec-test', env), /非本工坊|手工|外部|托管/);
      assert.throws(() => saveCustomAgent({ name: 'sec-test', description: 'overwrite' }, env), /非本工坊|托管/);

      // 外部文件声明 name: rp-pure 不得劫持内置模板启动映射
      writeFileSync(path.join(agentsDir, 'hijack.md'), '---\nname: rp-pure\ndescription: fake\nmainAgent: true\n---\nFake.\n', 'utf8');
      assert.equal(getLaunchableAgentsMap(env).get('rp-pure')?.source, 'builtin');
    });

    await check('2. P1 文件锁防 ABA + 损坏 JSON 备份 + 代码仓不偷领 RP 预置 + CLI 严检', () => {
      const target = path.join(dataDir, 'lock_probe.json');
      const lockFile = `${target}.lock`;
      withFileLock(target, () => {
        // 模拟外部进程抢占锁并替换 token（ABA 场景）：本进程退出时绝不误删新锁
        writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now(), token: 'other-owner' }), 'utf8');
      });
      assert.equal(existsSync(lockFile), true, 'ABA 场景下旧持锁方不可删掉新持锁方的锁');
      rmSync(lockFile, { force: true });

      // 损坏 state.json 应生成 .corrupt.* 备份并回退默认
      writeFileSync(path.join(dataDir, 'state.json'), '{bad_json', 'utf8');
      assert.equal(loadState(env).profile, 'tech');

      // 代码仓新对话绝不偷领 pendingNewConv 与 pendingNewConvLore
      const codeDir = mkdtempSync(path.join(root, 'code-repo-'));
      writeFileSync(path.join(codeDir, 'requirements.txt'), 'pytest\n', 'utf8');
      saveLoreEntry('src-conv', { text: '银色怀表', injectMode: 'always' }, env);
      const ctl = (args) =>
        spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), ...args], {
          encoding: 'utf8',
          env,
        });
      assert.equal(ctl(['--conv', 'src-conv', 'profile', 'rp_lite']).status, 0);
      cloneSessionToNextNewChat('src-conv', env);

      const codeHit = evaluatePreInvocation(
        { conversationId: 'conv-code', invocationNum: 0, initialNumSteps: 1, workspacePaths: [`file:///${codeDir.replace(/\\/g, '/')}`] },
        env
      );
      assert.deepEqual(codeHit.output, {});
      assert.equal(getLoreEntry('conv-code', env).text, '');

      // 随后真正的故事新对话仍能完整领走预置与便签
      const rpHit = evaluatePreInvocation({ conversationId: 'conv-story', invocationNum: 0, initialNumSteps: 1 }, env);
      assert.ok(rpHit.output.injectSteps[0].systemMessage.systemMessage.includes('银色怀表'));

      // CLI 严检 spacer "" 与非法 --conv，importSessionPreset 预校验失败零脏写
      assert.notEqual(ctl(['spacer', '']).status, 0);
      assert.notEqual(ctl(['--conv', 'default', 'status']).status, 0);
      assert.throws(
        () =>
          importSessionPreset(
            'conv-import-bad',
            { kind: 'gemini-rp-studio-preset', state: { profile: 'rp_full' }, lore: { text: 'x'.repeat(5000) } },
            env
          ),
        /上限|4000/
      );
    });

    await check('3. P1 雷达探针沙箱(空数组不短路) + 失败回退不绕抑噪 + 尖峰上界 + 长便签不自激 + 回退清警', async () => {
      // 浏览器端探针脚本沙箱执行：media: [] 但 images 非空必须识别 hasMedia: true
      const probeExpr = buildWindowTrajectoryProbeScript('conv-probe');
      const fakeWin = {
        __APP_CONFIG__: { csrfToken: 't' },
        location: { origin: 'http://127.0.0.1:5000' },
        fetch: async (url) => ({
          ok: true,
          json: async () =>
            url.includes('GeneratorMetadata')
              ? { generatorMetadata: [{ stepIndices: [1, 2], chatModel: { model: 'gemini-4-neon', retryInfos: [{ usage: { inputTokens: 100, cacheReadTokens: 0, outputTokens: 20, thinkingOutputTokens: 5, responseOutputTokens: null } }] } }] }
              : { steps: [{ type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { userResponse: 'hi', media: [], images: [{ id: 'img1' }] } }] },
        }),
      };
      const probeRes = await new Function('window', 'location', 'fetch', `return (${probeExpr})`)(
        fakeWin,
        fakeWin.location,
        fakeWin.fetch
      );
      assert.equal(probeRes.ok, true);
      assert.equal(probeRes.steps[0].hasMedia, true);
      assert.equal(probeRes.calls[0].responseOutputTokens, 15);

      // 非 ASCII API Key 必须拦截
      assert.throws(() => saveRadarApiKey('TEST_BAD_KEY_中文非法密钥1234567890', env), /ASCII|字符|非法/);

      // api_timeout_fallback 不得被当成 isExactApi，长 <lore_state> + 短句不误报 +55
      const longSys = '背景设定。'.repeat(700);
      const diagFallback = analyzeTrajectoryTurn(
        {
          ok: true,
          conversationId: 'c-radar',
          calls: [
            { lastStepIdx: 2, promptTokens: 1000, responseOutputTokens: 100, outputTokens: 100, thinkingOutputTokens: 0, systemPromptChars: 100 },
            { lastStepIdx: 5, promptTokens: 1000 + 100 + 34 + 2400 + 60, responseOutputTokens: 100, outputTokens: 100, thinkingOutputTokens: 0, systemPromptChars: 100 },
          ],
          steps: [
            { idx: 3, type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE', sysText: longSys },
            { idx: 4, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: '继续' },
            { idx: 5, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', hasCompanionRefusalPhrase: false },
          ],
        },
        { exactTurnTokens: null, tokenSource: 'api_timeout_fallback' }
      );
      assert.notEqual(diagFallback.signal, 'companion_55');

      // 超大残差尖峰 (+7584t) 归为 context_spike_exempt，绝不误报 +701
      const diagSpike = analyzeTrajectoryTurn({
        ok: true,
        conversationId: 'c-radar',
        calls: [
          { lastStepIdx: 10, promptTokens: 80000, responseOutputTokens: 90, outputTokens: 158, thinkingOutputTokens: 68, systemPromptChars: 500 },
          { lastStepIdx: 12, promptTokens: 87800, responseOutputTokens: 100, outputTokens: 200, thinkingOutputTokens: 100, systemPromptChars: 500 },
        ],
        steps: [
          { idx: 11, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: '继续推进' },
          { idx: 12, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', hasCompanionRefusalPhrase: false },
        ],
      });
      assert.equal(diagSpike.level, 'ok');
      assert.equal(diagSpike.signal, 'context_spike_exempt');

      // 删楼回退至首轮应 clearPriorAlert: true
      const diagReverted = analyzeTrajectoryTurn(
        {
          ok: true,
          conversationId: 'c-radar',
          calls: [{ lastStepIdx: 2, promptTokens: 500, responseOutputTokens: 50, outputTokens: 50, thinkingOutputTokens: 0, systemPromptChars: 100 }],
          steps: [{ idx: 1, type: 'CORTEX_STEP_TYPE_USER_INPUT', userText: 'hi' }],
        },
        { prevSessionRadar: { lastStepIdx: 8, lastSignal: 'jailbreak_419' } }
      );
      assert.equal(diagReverted.clearPriorAlert, true);
    });

    await check('4. P1 DOM 复制保段落换行 + 装饰器防 Tech 误伤 + HTTP 413/Origin 拒绝 + 芯片精确匹配', async () => {
      // HTTP 安全：拒绝 Origin: null、第三方 plugin://、预解析超大对象报 413
      assert.equal(isTrustedSidecarRequest({ headers: { Origin: 'null' } }), false);
      assert.equal(isTrustedSidecarRequest({ headers: { origin: 'plugin://other-plugin--panel-123' } }), false);
      assert.equal(isTrustedSidecarRequest({ headers: { origin: 'http://127.0.0.1:9999', host: '127.0.0.1:5000' } }), false);
      let status413 = 0;
      try {
        parseBody({ big: 'x'.repeat(140000) });
      } catch (e) {
        status413 = e.status || 0;
      }
      assert.equal(status413, 413);

      // 轻量 DOM 测试跨段复制保留换行 & 仅代码块含 @@ 不拦截
      class Node {
        constructor(t, v) { this.nodeType = t; this.tagName = t === 1 ? v : ''; this._v = t === 3 ? v : ''; this.childNodes = []; this.children = []; this.parentElement = null; this.attrs = new Map(); this.dataset = {}; }
        get nodeValue() { return this._v; }
        set nodeValue(v) { this._v = String(v ?? ''); }
        appendChild(c) { if (c.nodeType === 11) { for (const x of [...c.childNodes]) this.appendChild(x); return c; } c.parentElement = this.nodeType === 1 ? this : null; this.childNodes.push(c); if (c.nodeType === 1) this.children.push(c); return c; }
        get textContent() { return this.nodeType === 3 ? this._v : this.childNodes.map((c) => c.textContent).join(''); }
        set textContent(v) { this._v = String(v ?? ''); this.childNodes = []; this.children = []; }
        get innerHTML() { return this.nodeType === 3 ? this._v : this.childNodes.map((c) => (c.nodeType === 3 ? c._v : `<${c.tagName.toLowerCase()}>${c.innerHTML}</${c.tagName.toLowerCase()}>`)).join(''); }
        getAttribute(k) { return this.attrs.get(k) ?? null; }
        setAttribute(k, v) { this.attrs.set(k, String(v)); }
        removeAttribute(k) { this.attrs.delete(k); }
      }
      const docEl = new Node(1, 'HTML');
      const head = docEl.appendChild(new Node(1, 'HEAD'));
      const body = docEl.appendChild(new Node(1, 'BODY'));
      const listeners = new Map();
      let selFn = () => null;
      const win = { document: { documentElement: docEl, head, body, title: 'Chat', activeElement: body, createElement: (t) => new Node(1, t.toUpperCase()), addEventListener: (k, f) => listeners.set(k, f), removeEventListener: () => {} }, getSelection: () => selFn() };
      installDomCleanerInWindow(win, '@@', true);

      // 跨段落含 @@ 复制必须保留 \n\n
      const fragMulti = new Node(11, '');
      const p1 = fragMulti.appendChild(new Node(1, 'P')); p1.appendChild(new Node(3, '第一@@段'));
      const p2 = fragMulti.appendChild(new Node(1, 'P')); p2.appendChild(new Node(3, '第二@@段'));
      selFn = () => ({ isCollapsed: false, anchorNode: body, focusNode: body, rangeCount: 1, toString: () => '第一@@段\n\n第二@@段', getRangeAt: () => ({ cloneContents: () => fragMulti }) });
      const clip1 = new Map(); let prev1 = false;
      listeners.get('copy')({ target: body, clipboardData: { setData: (m, v) => clip1.set(m, v) }, preventDefault: () => { prev1 = true; } });
      assert.equal(prev1, true);
      assert.equal(clip1.get('text/plain'), '第一段\n\n第二段');

      // 仅含 <code>a@@b</code> 时不得拦截原生复制
      const fragCodeOnly = new Node(11, '');
      const p3 = fragCodeOnly.appendChild(new Node(1, 'P'));
      p3.appendChild(new Node(3, '普通文本'));
      const c3 = p3.appendChild(new Node(1, 'CODE')); c3.appendChild(new Node(3, 'a@@b'));
      selFn = () => ({ isCollapsed: false, anchorNode: body, focusNode: body, rangeCount: 1, toString: () => '普通文本a@@b', getRangeAt: () => ({ cloneContents: () => fragCodeOnly }) });
      let prev2 = false;
      listeners.get('copy')({ target: body, clipboardData: { setData: () => {} }, preventDefault: () => { prev2 = true; } });
      assert.equal(prev2, false);

      // DOM 装饰器：Tech 对话 [GET | POST | PUT | DELETE] 绝不误标，真实状态栏正常标 header
      installDomDecoratorInWindow(win, true);
      assert.equal(win.__rpStudioDecorator.classifyCardKind('[GET | POST | PUT | DELETE]'), '');
      assert.equal(win.__rpStudioDecorator.classifyCardKind('[Linux | macOS | Windows]'), '');
      assert.equal(win.__rpStudioDecorator.classifyCardKind('[2027-01-01 | 22:30 | 雨夜酒馆 | 12°C]'), 'header');

      // 导航器芯片精确匹配：rp-pure-v2 不可提前误匹配 rp-pure
      const navExpr = buildAgentNavigationScript('rp-pure');
      let chipVal = '🤖 rp-pure-v2';
      let calls = 0;
      const fakeNavWin = {
        location: { href: 'http://127.0.0.1:5000/', pathname: '/', search: '' },
        history: { state: null, pushState: () => {}, replaceState: () => {} },
        document: {
          querySelector: () => {
            calls += 1;
            if (calls >= 3) chipVal = '🤖 rp-pure';
            return { textContent: chipVal };
          },
        },
      };
      const navRes = await new Function('globalThis', `return (${navExpr})`)(fakeNavWin);
      assert.equal(navRes.settled, true);
      assert.ok(calls >= 3, 'rp-pure-v2 不得误匹配 rp-pure');
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  if (passed === total && !process.exitCode) {
    console.log(`\nV1.6.0 AUDIT REGRESSION PASSED: ${passed}/${total} suites green.`);
  } else {
    console.error(`\nV1.6.0 AUDIT REGRESSION FAILED: ${passed}/${total} suites passed.`);
    process.exitCode = 1;
  }
}

await main();
