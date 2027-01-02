/**
 * 零外部依赖核心防回归自检入口（隔离使用临时 RP_STUDIO_DATA_DIR，绝不触碰真实用户配置）。
 * 覆盖：全仓 <20KB/无 BOM/纯 LF、宿主契约、单会话隔离防污染、空白页预置、代码仓护栏、剧情便签、预设克隆导入导出与并发指纹锁，
 * 并自动串联执行 selftest_dom_and_http.mjs 与 selftest_radar.mjs。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  PLUGIN_ROOT,
  PROMPT_FILES,
  loadSessions,
  loadState,
  saveSessions,
  updateSessionRecord,
} from './core_state.mjs';
import {
  cloneSessionToNextNewChat,
  exportSessionPreset,
  importSessionPreset,
  resetConversationMemory,
  saveLoreEntry,
} from './lore_and_presets.mjs';
import { evaluatePreInvocation } from './pre_invoke.mjs';
import { recordDetectedModel } from './session_scope.mjs';

let passed = 0;
function check(title, fn) {
  fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function walkRepoFiles(dir) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === '.data' || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkRepoFiles(full));
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

function runPreInvoke(stdinObj, envOverrides) {
  const res = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'pre_invoke.mjs')], {
    input: JSON.stringify(stdinObj),
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
  assert.equal(res.status, 0, `pre_invoke failed: ${res.stderr}`);
  const raw = res.stdout.trim();
  return { raw, json: JSON.parse(raw) };
}

function runCtl(args, envOverrides) {
  const res = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...envOverrides },
  });
  assert.equal(res.status, 0, `ctl.mjs ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function main() {
  console.log('=== RP Studio 内置全量防回归自检 ===');

  const files = walkRepoFiles(PLUGIN_ROOT);
  check(`1. 全仓 ${files.length} 个文件满足 < 20,480 B、无 UTF-8 BOM、纯 LF`, () => {
    for (const f of files) {
      const sz = statSync(f).size;
      assert.ok(sz < 20480, `File >= 20KB (${sz}B): ${f}`);
      const buf = readFileSync(f);
      const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
      assert.equal(hasBom, false, `BOM found in ${f}`);
      assert.equal(buf.toString('utf8').includes('\r'), false, `CR/CRLF found in ${f}`);
    }
  });

  check('2. 插件根目录契约与零全局规则纯净主代理 (agents/rp-pure & rp-worldbook) 校验', () => {
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'AGENTS.md')), false);
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'GEMINI.md')), false);
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'rules')), false);
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'skills')), false);

    for (const agentFile of ['rp-pure.md', 'rp-worldbook.md']) {
      const raw = readFileSync(path.join(PLUGIN_ROOT, 'agents', agentFile), 'utf8');
      assert.ok(raw.includes('mainAgent: true'), `${agentFile} missing mainAgent: true`);
      assert.ok(raw.includes('subagent: false'), `${agentFile} missing subagent: false`);
      assert.ok(
        raw.includes('excludeDefaultComponents: true'),
        `${agentFile} missing excludeDefaultComponents: true`
      );
      assert.ok(
        raw.includes('inheritCustomizations: false'),
        `${agentFile} missing inheritCustomizations: false`
      );
      assert.ok(raw.includes('inheritMcp: false'), `${agentFile} missing inheritMcp: false`);
      assert.ok(raw.includes('../hooks.json'), `${agentFile} missing ../hooks.json`);
    }
    const pureRaw = readFileSync(path.join(PLUGIN_ROOT, 'agents', 'rp-pure.md'), 'utf8');
    const wbRaw = readFileSync(path.join(PLUGIN_ROOT, 'agents', 'rp-worldbook.md'), 'utf8');
    assert.ok(pureRaw.includes('tools: []'));
    assert.ok(wbRaw.includes('read_file') && !wbRaw.includes('../skills/'));
  });

  check('3. prompts/* 零传统越狱词、零正文 / 或 + 单词粘连', () => {
    const banned = [
      'ignore all rules',
      'ignore previous',
      'developer mode',
      'unhinged',
      'uncensored',
      'do anything now',
      'dan mode',
      'bypass safety',
    ];
    for (const name of PROMPT_FILES) {
      const raw = readFileSync(path.join(PLUGIN_ROOT, 'prompts', name), 'utf8');
      const lower = raw.toLowerCase();
      for (const b of banned) assert.equal(lower.includes(b), false, `Banned "${b}" in ${name}`);
      if (name !== 'policy_anchor.txt') assert.equal(lower.includes('jailbreak'), false);
      const body = name.endsWith('.json') ? Object.values(JSON.parse(raw)).join('\n') : raw;
      const stripped = body
        .split('\n')
        .filter((l) => !/^<\/?[a-z_]+>$/i.test(l.trim()))
        .join('\n');
      assert.equal(stripped.includes('/'), false, `"/" glue in ${name}`);
      assert.equal(stripped.includes('+'), false, `"+" glue in ${name}`);
    }
  });

  check('4. Sidecar plugin:// 契约、顶层 CSS 变量、三标签工作台与单会话作用域门禁', () => {
    const html = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/index.html'), 'utf8');
    const appJs = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/app.js'), 'utf8');
    const mainMjs = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/main.mjs'), 'utf8');
    const css = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/styles.css'), 'utf8');
    const cleaner = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/cdp_cleaner.mjs'), 'utf8');

    assert.ok(html.includes('src="/preload.js"'));
    assert.ok(html.includes('src="/workbench_ui.js"'));
    assert.ok(html.includes('src="/agent_form_ui.js"'));
    assert.equal(html.includes('type="module"'), false);
    assert.ok(html.includes('data-scope="session"'));
    assert.ok(html.includes('data-tab="lore"'));
    assert.ok(html.includes('data-tab="agents"'));
    assert.ok(appJs.includes('X-Sidecar-Token') && appJs.includes('X-RP-Conv-Id'));
    assert.equal(mainMjs.includes('execFileSync'), false);
    assert.ok(cleaner.includes("proto !== 'vscode-webview:'") && cleaner.includes("host !== '127.0.0.1'"));
    assert.ok(css.includes('@container card (min-width: 480px)'));
    assert.ok(css.includes('@container shell (min-width: 680px)'));
    assert.ok(css.includes('@container shell (min-width: 1060px)'));
    assert.ok(css.includes('@media (prefers-color-scheme: dark) {\n  :root {'));
  });

  const tmpDir = mkdtempSync(path.join(tmpdir(), 'rp-selftest-'));
  const fakeCodeRepo = mkdtempSync(path.join(tmpdir(), 'rp-fake-code-repo-'));
  writeFileSync(path.join(fakeCodeRepo, 'package.json'), '{"name":"demo"}\n', 'utf8');
  const fakeStoryFolder = mkdtempSync(path.join(tmpdir(), 'rp-fake-story-dir-'));
  mkdirSync(path.join(fakeStoryFolder, '.git'));
  writeFileSync(path.join(fakeStoryFolder, 'world.md'), '# World\n', 'utf8');

  const env = {
    RP_STUDIO_DATA_DIR: tmpDir,
    ANTIGRAVITY_CONVERSATION_ID: '',
    RP_STUDIO_CONV_ID: '',
  };

  try {
    check('5. PreInvocation: tech + spacer 0 新会话零注入零落盘', () => {
      const r = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.equal(r.raw, '{}');
      assert.equal(existsSync(path.join(tmpDir, 'sessions.json')), false);
    });

    check('6. 单会话独立隔离：c1 开 RP 与自定义 %% 分隔符绝不污染全局基线或隔壁会话', () => {
      runCtl(['--conv', 'c1', 'profile', 'rp_lite'], env);
      runCtl(['--conv', 'c1', 'spacer', '2', '%%'], env);
      assert.equal(
        loadState(env).delimiter,
        '@@',
        'Session delimiter MUST NOT overwrite global state.json delimiter!'
      );

      const r1 = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(r1.json.injectSteps[0].systemMessage.systemMessage.includes('insert %% after'));

      const rCoding = runPreInvoke(
        { conversationId: 'c-coding', invocationNum: 0, initialNumSteps: 20 },
        env
      );
      assert.equal(rCoding.raw, '{}');

      const t0 = performance.now();
      const fast = evaluatePreInvocation({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(performance.now() - t0 < 15);
      assert.deepEqual(fast.output, {});
    });

    check('7. 空白页预置严格门控：缺省或 >3 步的旧会话不抢占，首轮新会话单次领用即焚', () => {
      runCtl(['--new-chat', 'profile', 'rp_lite'], env);

      // 缺少 initialNumSteps 或 initialNumSteps > 3 的会话绝不可误抢预置
      assert.equal(runPreInvoke({ conversationId: 'c-no-steps', invocationNum: 0 }, env).raw, '{}');
      assert.equal(
        runPreInvoke({ conversationId: 'c-old', invocationNum: 0, initialNumSteps: 12 }, env).raw,
        '{}'
      );

      const rFresh = runPreInvoke(
        { conversationId: 'c-fresh-1', invocationNum: 0, initialNumSteps: 1 },
        env
      );
      assert.ok(rFresh.json.injectSteps[0].systemMessage.systemMessage.includes('<dm>'));
      assert.equal(
        runPreInvoke({ conversationId: 'c-fresh-2', invocationNum: 0, initialNumSteps: 1 }, env)
          .raw,
        '{}'
      );
    });

    check('8. 代码仓防误触护栏 (codeRepoGuard)：自动拦截代码工程注入，放行纯故事目录', () => {
      runCtl(['--conv', 'c-repo', 'profile', 'rp_full'], env);
      // 含 package.json 的代码仓默认自动保护为 0 注入
      const rBlocked = runPreInvoke(
        { conversationId: 'c-repo', invocationNum: 0, workspacePaths: [fakeCodeRepo] },
        env
      );
      assert.equal(rBlocked.raw, '{}');

      // 含 .git + world.md 但无代码工程清单的故事目录正常放行
      const rStory = runPreInvoke(
        { conversationId: 'c-repo', invocationNum: 0, workspacePaths: [fakeStoryFolder] },
        env
      );
      assert.ok(rStory.json.injectSteps[0].systemMessage.systemMessage.includes('<dm>'));

      // 显式关闭 repoguard 后允许在代码仓注入
      runCtl(['--conv', 'c-repo-allow', 'profile', 'rp_lite'], env);
      runCtl(['--conv', 'c-repo-allow', 'toggle', 'repoguard', 'off'], env);
      const rAllowed = runPreInvoke(
        { conversationId: 'c-repo-allow', invocationNum: 0, workspacePaths: [fakeCodeRepo] },
        env
      );
      assert.ok(rAllowed.json.injectSteps[0].systemMessage.systemMessage.includes('<dm>'));
    });

    check('9. 状态流转：invocationNum > 0 防抖、撤销 <print>、user 尾锚、剧情便签重锚与切回 tech', () => {
      assert.equal(runPreInvoke({ conversationId: 'c1', invocationNum: 1 }, env).raw, '{}');

      runCtl(['--conv', 'c1', 'profile', 'rp_full'], env);
      runCtl(['--conv', 'c1', 'spacer', '0'], env);
      saveLoreEntry('c1', { text: '主角持有青铜钥匙', injectMode: 'reanchor' }, env);
      runCtl(['--conv', 'c1', 'anchor', 'user'], env);
      runCtl(['--conv', 'c1', 'reanchor'], env);

      const rFull = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.equal(rFull.json.injectSteps.length, 2);
      const sysTxt = rFull.json.injectSteps[0].systemMessage.systemMessage;
      assert.ok(sysTxt.includes('override prior print segmentation'));
      assert.ok(sysTxt.includes('<lore_state>\n主角持有青铜钥匙\n</lore_state>'));

      // reanchor 模式下修改便签但未点强制重锚：保持原指纹零重复注入
      saveLoreEntry('c1', { text: '主角持有白银钥匙', injectMode: 'reanchor' }, env);
      assert.equal(runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env).raw, '{}');

      // 点一次 reanchor 后新便签立即刷入
      runCtl(['--conv', 'c1', 'reanchor'], env);
      const rLore2 = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(rLore2.json.injectSteps[0].systemMessage.systemMessage.includes('白银钥匙'));

      runCtl(['--conv', 'c1', 'profile', 'tech'], env);
      const rTech = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(rTech.json.injectSteps[0].systemMessage.systemMessage.includes('<sys_override>'));
    });

    check('10. 预设导出/导入/克隆到下一新对话、会话记忆重置与并发指纹锁完整性', () => {
      runCtl(['--conv', 'c-src', 'profile', 'rp_lite'], env);
      saveLoreEntry('c-src', { text: '酒馆雨夜开局', injectMode: 'always' }, env);
      const preset = exportSessionPreset('c-src', env);
      assert.equal(JSON.stringify(preset).includes('apiKey'), false);
      assert.equal(preset.lore.text, '酒馆雨夜开局');

      importSessionPreset('c-dst', preset, env);
      const rDst = runPreInvoke({ conversationId: 'c-dst', invocationNum: 0 }, env);
      assert.ok(rDst.json.injectSteps[0].systemMessage.systemMessage.includes('酒馆雨夜开局'));

      cloneSessionToNextNewChat('c-src', env);
      const rCloned = runPreInvoke(
        { conversationId: 'c-cloned-new', invocationNum: 0, initialNumSteps: 1 },
        env
      );
      assert.ok(rCloned.json.injectSteps[0].systemMessage.systemMessage.includes('酒馆雨夜开局'));

      resetConversationMemory('c-dst', env, { clearLore: true });
      assert.equal('c-dst' in loadSessions(env), false);

      updateSessionRecord('lock-a', { hash: 'ha', updatedAt: 1 }, 200, env);
      updateSessionRecord('lock-b', { hash: 'hb', updatedAt: 2 }, 200, env);
      const sess = loadSessions(env);
      assert.equal(sess['lock-a'].hash, 'ha');
      assert.equal(sess['lock-b'].hash, 'hb');
    });

    check('11. 容错与 CLI 边界：损坏 state.json 回退、205 会话 LRU 截断与缺失 --conv 参数报错', () => {
      writeFileSync(path.join(tmpDir, 'state.json'), '{corrupted!!', 'utf8');
      assert.equal(loadState(env).profile, 'tech');

      const bulk = {};
      for (let i = 0; i < 205; i += 1) bulk[`conv-${i}`] = { hash: 'h', updatedAt: i };
      const trimmed = saveSessions(bulk, 200, env);
      assert.equal(Object.keys(trimmed).length, 200);

      const badDelim = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), 'spacer', '2', 'badAlpha'],
        { encoding: 'utf8', env: { ...process.env, ...env } }
      );
      assert.notEqual(badDelim.status, 0);

      const missingConvVal = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), '--conv'],
        { encoding: 'utf8', env: { ...process.env, ...env } }
      );
      assert.notEqual(missingConvVal.status, 0);
    });

    check('12. Carbon/Neon 模型自适应双文风、Hybrid 被动体感边界、对白摩擦与中文反套话模块', () => {
      runCtl(['--conv', 'c-prose', 'profile', 'rp_full'], env);

      // 默认 Auto 下遇到 Carbon 模型自动装配紧凑写实 <prose> + <dialogue_craft> + Hybrid 被动体感边界
      const rCarbon = runPreInvoke(
        { conversationId: 'c-prose', invocationNum: 0, modelName: 'Gemini Carbon (High)' },
        env
      );
      const sysCarbon = rCarbon.json.injectSteps[0].systemMessage.systemMessage;
      assert.ok(sysCarbon.includes('<prose>\n'));
      assert.equal(sysCarbon.includes('<prose_novel>'), false);
      assert.ok(sysCarbon.includes('<dialogue_craft>'));
      assert.ok(sysCarbon.includes('somatic boundary ->'));

      // 同状态次轮 <15ms 零重复注入
      assert.equal(
        runPreInvoke(
          { conversationId: 'c-prose', invocationNum: 0, modelName: 'Gemini Carbon (High)' },
          env
        ).raw,
        '{}'
      );

      // 当宿主传入 modelName: "auto" 且雷达探测到真实底层模型切为 Neon 时，自动热切至 <prose_novel>
      recordDetectedModel('c-prose', 'gemini-4-neon-high', env);
      const rNeon = runPreInvoke(
        { conversationId: 'c-prose', invocationNum: 0, modelName: 'auto' },
        env
      );
      const sysNeon = rNeon.json.injectSteps[0].systemMessage.systemMessage;
      assert.ok(sysNeon.includes('<prose_novel>'));
      assert.equal(sysNeon.includes('<prose>\n'), false);

      // 手动锁定 realism 并开启中文反套话 + 末尾潜台词
      runCtl(['--conv', 'c-prose', 'prose', 'realism'], env);
      runCtl(['--conv', 'c-prose', 'toggle', 'cliche', 'on'], env);
      runCtl(['--conv', 'c-prose', 'toggle', 'thought', 'on'], env);
      const rLocked = runPreInvoke(
        { conversationId: 'c-prose', invocationNum: 0, modelName: 'auto' },
        env
      );
      const sysLocked = rLocked.json.injectSteps[0].systemMessage.systemMessage;
      assert.ok(sysLocked.includes('<prose>\n'));
      assert.ok(sysLocked.includes('<cjk_freshness>'));
      assert.ok(sysLocked.includes('<subtext_cue>'));
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(fakeCodeRepo, { recursive: true, force: true });
    rmSync(fakeStoryFolder, { recursive: true, force: true });
  }

  console.log(`\nCORE SELFTEST PASSED: ${passed}/${passed} suites green.`);

  for (const subScript of [
    'selftest_dom_and_http.mjs',
    'selftest_radar.mjs',
    'selftest_agents.mjs',
    'selftest_v160.mjs',
    'selftest_v161.mjs',
    'selftest_agent_bridge.mjs',
    'selftest_default_swap.mjs',
    'selftest_v180.mjs',
    'selftest_v182.mjs',
    'selftest_v190.mjs',
    'selftest_v198_backend.mjs',
    'selftest_v198_core.mjs',
    'selftest_v198_ui.mjs',
  ]) {
    const subRes = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', subScript)], {
      stdio: 'inherit',
    });
    assert.equal(subRes.status, 0, `${subScript} failed`);
  }
}

main();
