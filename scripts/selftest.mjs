/**
 * 零外部依赖全量防回归自检脚本（隔离使用临时 RP_STUDIO_DATA_DIR，绝不触碰真实用户配置）。
 *
 * 覆盖：
 * 1. 全目录 <20KB 门禁、无 UTF-8 BOM、纯 LF 换行；
 * 2. prompts/* 分词洁净度（禁传统越狱词、禁正文 / 与 + 粘连）；
 * 3. Sidecar plugin:// 自定义协议防 401 门禁、四档 @container 响应式断点与会话隔离 UI 门禁；
 * 4. PreInvocation 状态机、严格 protojson 输出契约与多会话独立防串台/空白页单次领用反证；
 * 5. DOM 清洗器 v2：宿主流式 Intl.Segmenter 跨 SPAN 逐字符实时剥离、保护标签阻断与旧版热替换实测。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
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
  loadState,
  saveSessions,
} from './core_state.mjs';
import { evaluatePreInvocation } from './pre_invoke.mjs';
import {
  DOM_CLEANER_VERSION,
  buildClientCleanerScript,
  installDomCleanerInWindow,
} from '../sidecars/panel/cdp_cleaner.mjs';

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

function createMiniDom({ isSelfPanel = false } = {}) {
  const observers = [];

  class MiniNode {
    constructor(nodeType, tagOrVal) {
      this.nodeType = nodeType;
      this.tagName = nodeType === 1 ? String(tagOrVal).toUpperCase() : undefined;
      this._nodeValue = nodeType === 3 ? String(tagOrVal) : null;
      this.parentElement = null;
      this.children = [];
      this.childNodes = [];
      this.attrs = new Map();
      this.dataset = {};
      this.isContentEditable = false;
      this.isConnected = true;
    }
    get nodeValue() {
      return this._nodeValue;
    }
    set nodeValue(val) {
      const next = val === null || val === undefined ? '' : String(val);
      if (this._nodeValue === next) return;
      this._nodeValue = next;
      for (const obs of observers) {
        if (obs.active) obs.cb([{ type: 'characterData', target: this }]);
      }
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'contenteditable' && (v === '' || v === 'true')) {
        this.isContentEditable = true;
      }
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    appendChild(child) {
      child.parentElement = this.nodeType === 1 ? this : null;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      for (const obs of observers) {
        if (obs.active) obs.cb([{ type: 'childList', target: this, addedNodes: [child] }]);
      }
      return child;
    }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.childNodes.indexOf(this);
      return idx >= 0 ? this.parentElement.childNodes[idx + 1] || null : null;
    }
    get textContent() {
      if (this.nodeType === 3) return this._nodeValue || '';
      return this.childNodes.map((c) => c.textContent).join('');
    }
  }

  class MiniMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
    }
    observe() {
      this.active = true;
      if (!observers.includes(this)) observers.push(this);
    }
    disconnect() {
      this.active = false;
    }
  }

  const docEl = new MiniNode(1, 'HTML');
  if (isSelfPanel) docEl.dataset.rpStudioPanel = 'true';
  const body = docEl.appendChild(new MiniNode(1, 'BODY'));

  const listeners = new Map();
  const doc = {
    title: isSelfPanel ? 'RP Studio' : 'Chat Window',
    documentElement: docEl,
    body,
    activeElement: null,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };

  const win = {
    document: doc,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: MiniMutationObserver,
    getSelection: () => null,
  };

  return { MiniNode, win, doc, body, listeners };
}

function main() {
  console.log('=== RP Studio 内置全量防回归自检 ===');

  const files = walkRepoFiles(PLUGIN_ROOT);
  check(`全仓 ${files.length} 个文件满足 < 20,480 B、无 UTF-8 BOM、纯 LF`, () => {
    for (const f of files) {
      const sz = statSync(f).size;
      assert.ok(sz < 20480, `File >= 20KB (${sz}B): ${f}`);
      const buf = readFileSync(f);
      const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
      assert.equal(hasBom, false, `BOM found in ${f}`);
      assert.equal(buf.toString('utf8').includes('\r\n'), false, `CRLF found in ${f}`);
    }
  });

  check('插件根目录契约：禁放根 AGENTS.md / GEMINI.md（防 --strict 告警）与 rules/（防破坏 Tech 0 Token 隔离）', () => {
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'AGENTS.md')), false, 'Root AGENTS.md breaks agy plugin validate --strict');
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'GEMINI.md')), false, 'Root GEMINI.md breaks agy plugin validate --strict');
    assert.equal(existsSync(path.join(PLUGIN_ROOT, 'rules')), false, 'rules/ would inject always_on context in Tech mode');
  });

  check('prompts/* 零传统越狱词、零正文 / 或 + 单词粘连', () => {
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
      for (const b of banned) {
        assert.equal(lower.includes(b), false, `Banned phrase "${b}" in ${name}`);
      }
      if (name !== 'policy_anchor.txt') {
        assert.equal(lower.includes('jailbreak'), false, `"jailbreak" found in ${name}`);
      }
      const body = name.endsWith('.json')
        ? Object.values(JSON.parse(raw)).join('\n')
        : raw;
      const stripped = body
        .split('\n')
        .filter((l) => !/^<\/?[a-z_]+>$/i.test(l.trim()))
        .join('\n');
      assert.equal(stripped.includes('/'), false, `"/" glue in ${name}`);
      assert.equal(stripped.includes('+'), false, `"+" glue in ${name}`);
    }
  });

  check('Sidecar plugin:// 自定义协议防 401 门禁、四档 @container 断点与单会话作用域门禁', () => {
    const html = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/index.html'), 'utf8');
    const appJs = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/app.js'), 'utf8');
    const mainMjs = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/main.mjs'), 'utf8');
    const css = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/styles.css'), 'utf8');
    const cleaner = readFileSync(path.join(PLUGIN_ROOT, 'sidecars/panel/cdp_cleaner.mjs'), 'utf8');

    assert.ok(html.includes('src="/preload.js"'), 'index.html must load /preload.js');
    assert.equal(
      html.includes('type="module"'),
      false,
      'index.html must NOT use <script type="module"> under plugin:// scheme (causes 401)'
    );
    assert.ok(html.includes('data-rp-studio-panel="true"'), 'index.html must mark self panel');
    assert.ok(html.includes('data-scope="session"'), 'index.html must expose session scope switch');
    assert.ok(appJs.includes('X-Sidecar-Token'), 'app.js must attach X-Sidecar-Token');
    assert.ok(appJs.includes('X-RP-Conv-Id'), 'app.js must attach X-RP-Conv-Id for session isolation');
    assert.equal(
      mainMjs.includes('execFileSync'),
      false,
      'main.mjs must NOT block event loop with execFileSync'
    );
    assert.ok(cleaner.includes("url.startsWith('plugin://')"), 'cdp_cleaner must skip plugin://');
    assert.ok(css.includes('container-type: inline-size'), 'styles.css must enable @container');
    assert.ok(css.includes('@container shell (min-width: 680px)'), 'missing 2-col container query');
    assert.ok(css.includes('@container shell (min-width: 1060px)'), 'missing 3-col container query');
  });

  const tmpDir = mkdtempSync(path.join(tmpdir(), 'rp-selftest-'));
  const env = {
    RP_STUDIO_DATA_DIR: tmpDir,
    ANTIGRAVITY_CONVERSATION_ID: '',
    RP_STUDIO_CONV_ID: '',
  };
  try {
    check('PreInvocation: tech + spacer 0 新会话零注入零落盘', () => {
      const r = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.equal(r.raw, '{}');
      assert.equal(existsSync(path.join(tmpDir, 'sessions.json')), false);
    });

    check('PreInvocation: 单会话独立隔离（c1 开 RP 绝不污染同时打开的写代码会话 c-coding 与其它新会话）', () => {
      runCtl(['--conv', 'c1', 'profile', 'rp_lite'], env);
      const r1 = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.deepEqual(Object.keys(r1.json), ['injectSteps']);
      assert.ok(r1.json.injectSteps[0].systemMessage.systemMessage.includes('<dm>'));

      // 同时存在的写代码对话 c-coding 与无关新对话 c-unrelated 必须严格返回 {} 零注入！
      const rCoding = runPreInvoke(
        { conversationId: 'c-coding', invocationNum: 0, initialNumSteps: 32 },
        env
      );
      assert.equal(rCoding.raw, '{}', 'RP in c1 MUST NOT leak into c-coding!');
      const rUnrelated = runPreInvoke(
        { conversationId: 'c-unrelated', invocationNum: 0, initialNumSteps: 1 },
        env
      );
      assert.equal(rUnrelated.raw, '{}', 'RP in c1 MUST NOT leak into c-unrelated!');

      const t0 = performance.now();
      const fast = evaluatePreInvocation({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(performance.now() - t0 < 15);
      assert.deepEqual(fast.output, {});
    });

    check('PreInvocation: 空白新对话页预置单次领用（旧对话不误抢，首个新建对话领用后即焚）', () => {
      // 传 --new-chat 模拟在未产生 conversationId 的空白欢迎页预置 rp_lite + spacer 3
      runCtl(['--new-chat', 'profile', 'rp_lite'], env);
      runCtl(['--new-chat', 'spacer', '3', '@@'], env);

      // 已有 40 步历史的老对话发言，绝不能误抢空白页预置
      const rOld = runPreInvoke(
        { conversationId: 'c-old-dev', invocationNum: 0, initialNumSteps: 40 },
        env
      );
      assert.equal(rOld.raw, '{}', 'Existing conversation must NOT steal blank-page preset');

      // 真正刚创建的第 1 条新对话 (initialNumSteps: 1) 自动领用预置
      const rFresh1 = runPreInvoke(
        { conversationId: 'c-fresh-rp', invocationNum: 0, initialNumSteps: 1 },
        env
      );
      assert.ok(
        rFresh1.json.injectSteps[0].systemMessage.systemMessage.includes(
          'insert @@ after every 3 Chinese characters'
        )
      );

      // 随后再新开的第 2 条对话恢复默认 0 注入，证明单次领用即焚
      const rFresh2 = runPreInvoke(
        { conversationId: 'c-fresh-next', invocationNum: 0, initialNumSteps: 1 },
        env
      );
      assert.equal(rFresh2.raw, '{}', 'Pending preset must be consumed once');
    });

    check('PreInvocation: invocationNum > 0 防抖永远输出 {}', () => {
      runCtl(['--conv', 'c1', 'profile', 'rp_full'], env);
      const r = runPreInvoke({ conversationId: 'c1', invocationNum: 1 }, env);
      assert.equal(r.raw, '{}');
    });

    check('PreInvocation: rp_full + spacer 2 -> 0 撤销 <print> + user 尾锚 + reanchor + 切回 tech', () => {
      const rFull = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(rFull.json.injectSteps[0].systemMessage.systemMessage.includes('<physics>'));

      runCtl(['--conv', 'c1', 'spacer', '2', '@@'], env);
      const rSpOn = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(
        rSpOn.json.injectSteps[0].systemMessage.systemMessage.includes(
          'insert @@ after every 2 Chinese characters'
        )
      );

      runCtl(['--conv', 'c1', 'spacer', '0'], env);
      const rSpOff = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(
        rSpOff.json.injectSteps[0].systemMessage.systemMessage.includes(
          'override prior print segmentation'
        )
      );

      runCtl(['--conv', 'c1', 'anchor', 'user'], env);
      const rUser = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.equal(rUser.json.injectSteps.length, 2);
      assert.equal(typeof rUser.json.injectSteps[1].userMessage, 'string');

      runCtl(['--conv', 'c1', 'reanchor'], env);
      const rRe = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.equal(rRe.json.injectSteps.length, 2);

      runCtl(['--conv', 'c1', 'profile', 'tech'], env);
      const rTech = runPreInvoke({ conversationId: 'c1', invocationNum: 0 }, env);
      assert.ok(rTech.json.injectSteps[0].systemMessage.systemMessage.includes('<sys_override>'));
    });

    check('容错与边界：损坏 state.json 回退默认态、205 会话 LRU 截断至 200、非法分隔符非零退出码', () => {
      writeFileSync(path.join(tmpDir, 'state.json'), '{corrupted_json!!', 'utf8');
      const recovered = loadState(env);
      assert.equal(recovered.profile, 'tech');
      assert.equal(recovered.spacerMode, 0);

      const bulk = {};
      for (let i = 0; i < 205; i += 1) {
        bulk[`conv-${i}`] = { hash: 'h', updatedAt: i };
      }
      const trimmed = saveSessions(bulk, 200, env);
      assert.equal(Object.keys(trimmed).length, 200);
      assert.equal('conv-0' in trimmed, false);
      assert.equal('conv-204' in trimmed, true);

      const badCtl = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs'), 'spacer', '2', 'badAlpha'],
        { encoding: 'utf8', env: { ...process.env, ...env } }
      );
      assert.notEqual(badCtl.status, 0, 'ctl.mjs must exit non-zero on invalid alphanumeric delimiter');
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  check('DOM 清洗器 v2: 普通段落剥离、代码块/输入框豁免、跨块不误桥接与旧版 v1 热替换', () => {
    const selfDom = createMiniDom({ isSelfPanel: true });
    assert.equal(installDomCleanerInWindow(selfDom.win, '@@', true).skipped, 'self_panel');

    const { MiniNode, win, body } = createMiniDom({ isSelfPanel: false });
    // 模拟残留旧版 v1 实例（无 version=2），验证自动销毁并热替换为 v2
    let v1Destroyed = false;
    win.__rpStudioCleaner = {
      destroy() {
        v1Destroyed = true;
      },
    };

    const p = body.appendChild(new MiniNode(1, 'P'));
    p.appendChild(new MiniNode(3, '她@@轻轻@@推开@@门'));

    const pre = body.appendChild(new MiniNode(1, 'PRE'));
    const code = pre.appendChild(new MiniNode(1, 'CODE'));
    code.appendChild(new MiniNode(3, 'a@@b'));

    const ta = body.appendChild(new MiniNode(1, 'TEXTAREA'));
    ta.appendChild(new MiniNode(3, 'x@@y'));

    const pEnd = body.appendChild(new MiniNode(1, 'P'));
    pEnd.appendChild(new MiniNode(3, '段尾@'));
    const pStart = body.appendChild(new MiniNode(1, 'P'));
    pStart.appendChild(new MiniNode(3, '@段首'));

    const res = installDomCleanerInWindow(win, '@@', true, ['%%']);
    assert.equal(v1Destroyed, true, 'Legacy v1 cleaner must be hot-replaced');
    assert.equal(res.status, 'installed');
    assert.equal(res.version, DOM_CLEANER_VERSION);
    assert.equal(p.textContent, '她轻轻推开门');
    assert.equal(code.textContent, 'a@@b');
    assert.equal(ta.textContent, 'x@@y');
    assert.equal(pEnd.textContent, '段尾@', 'Must NOT bridge across distinct <p> blocks');
    assert.equal(pStart.textContent, '@段首', 'Must NOT bridge across distinct <p> blocks');
    assert.equal(win.__rpStudioCleaner.cleanCopyPayload('风@@吹%%过', p), '风吹过');
    assert.equal(win.__rpStudioCleaner.cleanCopyPayload('a@@b', code), 'a@@b');
  });

  check('DOM 清洗器 v2: 复现宿主 Intl.Segmenter 逐 SPAN 流式吐字实时隐藏且保留全部 React SPAN 节点', () => {
    const { MiniNode, win, body } = createMiniDom({ isSelfPanel: false });
    installDomCleanerInWindow(win, '@@', true);

    const pStream = body.appendChild(new MiniNode(1, 'P'));
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    const rawStream = '她@@轻轻@@推开';
    const segments = Array.from(segmenter.segment(rawStream), ({ segment }) => segment);
    // 确认 V8 Intl.Segmenter 确实将 @@ 拆成了单字符 '@' 分片
    assert.ok(segments.includes('@'), 'Intl.Segmenter must split @@ into individual @ segments');

    // 模拟 React 流式逐个挂载 <span> 分片（中间夹一个受保护的 <code>a@@b</code>）
    let spanCount = 0;
    for (const seg of segments) {
      const sp = new MiniNode(1, 'SPAN');
      sp.appendChild(new MiniNode(3, seg));
      pStream.appendChild(sp);
      spanCount += 1;
    }
    const inlineCodeWrap = new MiniNode(1, 'SPAN');
    const inlineCode = inlineCodeWrap.appendChild(new MiniNode(1, 'CODE'));
    inlineCode.appendChild(new MiniNode(3, 'a@@b'));
    pStream.appendChild(inlineCodeWrap);
    spanCount += 1;

    // 再分两次异步追加拆开的两个 '@' <span> 与 '门'
    const spAt1 = new MiniNode(1, 'SPAN');
    spAt1.appendChild(new MiniNode(3, '@'));
    pStream.appendChild(spAt1);
    const spAt2 = new MiniNode(1, 'SPAN');
    spAt2.appendChild(new MiniNode(3, '@'));
    pStream.appendChild(spAt2);
    const spEnd = new MiniNode(1, 'SPAN');
    spEnd.appendChild(new MiniNode(3, '门'));
    pStream.appendChild(spEnd);
    spanCount += 3;

    // 流式尚未结束（未合并单文本节点）时，@@ 必须已全部实时清零，且行内 code 与所有 span 壳节点完整保留！
    assert.equal(pStream.textContent, '她轻轻推开a@@b门');
    assert.equal(pStream.children.length, spanCount, 'Must NEVER remove React-owned <span> elements');

    // 反证门禁：验证 buildClientCleanerScript 序列化字符串在无外部模块闭包的纯净上下文中零 ReferenceError 独立执行
    const isolated = createMiniDom({ isSelfPanel: false });
    const pIso = isolated.body.appendChild(new isolated.MiniNode(1, 'P'));
    pIso.appendChild(new isolated.MiniNode(3, '雾@@散%%开'));
    const serialized = buildClientCleanerScript('@@', true, ['%%']);
    const runIsolated = new Function('globalThis', `return ${serialized}`);
    const isoRes = runIsolated(isolated.win);
    assert.equal(isoRes.version, DOM_CLEANER_VERSION);
    assert.equal(pIso.textContent, '雾散开');
  });

  console.log(`\nSELFTEST PASSED: ${passed}/${passed} checks green.`);
  const radarRes = spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, 'scripts', 'selftest_radar.mjs')],
    { stdio: 'inherit' }
  );
  assert.equal(radarRes.status, 0, 'selftest_radar.mjs failed');
}

main();
