/**
 * 主代理工坊 (Agent Studio) + 初始上下文盘点 + 多模态雷达豁免正反向自检套件。
 *
 * 物理隔离红线：全程仅使用临时目录（RP_STUDIO_DATA_DIR / RP_STUDIO_GEMINI_DIR / RP_STUDIO_AGENTS_DIR），
 * 绝不触碰用户正式 ~/.gemini/config/agents/ 与正式 PLUGIN_DATA。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyLinkedProfileAfterLaunch } from '../sidecars/panel/agent_api.mjs';
import { buildAgentNavigationScript, isValidLaunchAgentName } from '../sidecars/panel/cdp_agent_launcher.mjs';
import { analyzeTrajectoryTurn } from '../sidecars/panel/radar_classifier.mjs';
import {
  ATTACHED_CTX_END,
  ATTACHED_CTX_START,
  toAgentFrontmatterPath,
} from './agent_context_attach.mjs';
import { readSkillMeta } from './context_catalog.mjs';
import {
  deleteCustomAgent,
  getLaunchableAgentsMap,
  listStudioAgents,
  saveCustomAgent,
} from './agent_factory.mjs';
import {
  collectContextInventory,
  estimateAgentContextBudget,
} from './context_inventory.mjs';
import { loadEffectiveState } from './session_scope.mjs';

let passed = 0;
let total = 0;
function test(name, fn) {
  total += 1;
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}\n    ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

function createMockGeminiEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-studio-agent-test-'));
  const geminiDir = path.join(root, '.gemini');
  const cfgDir = path.join(geminiDir, 'config');
  const agentsDir = path.join(cfgDir, 'agents');
  const dataDir = path.join(root, 'plugin_data');
  const mcpSchemasDir = path.join(geminiDir, 'antigravity', 'mcp', 'secret-mcp');

  mkdirSync(path.join(cfgDir, 'skills', 'demo-skill'), { recursive: true });
  mkdirSync(path.join(cfgDir, 'skills', 'block-scalar-skill'), { recursive: true });
  mkdirSync(path.join(cfgDir, 'plugins', 'demo-plugin', 'rules'), { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(mcpSchemasDir, { recursive: true });

  writeFileSync(path.join(cfgDir, 'AGENTS.md'), '# Global Rule\nAlways be concise.\n', 'utf8');
  writeFileSync(
    path.join(cfgDir, 'skills', 'demo-skill', 'SKILL.md'),
    '---\nname: demo-skill\ndescription: Demo global skill for testing.\n---\n# Demo\n',
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'skills', 'block-scalar-skill', 'SKILL.md'),
    '---\nname: block-scalar-skill\ndescription: >-\n  Multi-line folded description\n  spanning two lines.\n---\n# Block\n',
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'config.json'),
    JSON.stringify({ plugins: { 'demo-plugin': { enabled: false } } }),
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        'secret-mcp': {
          command: 'node',
          args: ['-e', 'console.log(1)'],
          env: { TOP_SECRET_KEY: 'sk-FAKE-SECRET-99999' },
          disabled: true,
        },
        'http-mcp': {
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer fake-token-88888' },
          disabled: false,
        },
      },
    }),
    'utf8'
  );
  writeFileSync(path.join(mcpSchemasDir, 'tool_a.json'), '{}', 'utf8');
  writeFileSync(path.join(mcpSchemasDir, 'tool_b.json'), '{}', 'utf8');

  writeFileSync(
    path.join(cfgDir, 'plugins', 'demo-plugin', 'plugin.json'),
    JSON.stringify({ name: 'demo-plugin', displayName: 'Demo Plugin', version: '1.0.0' }),
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'plugins', 'demo-plugin', 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        bridge: {
          command: 'node',
          args: ['${PLUGIN_ROOT}/run.mjs'],
          env: { DATA: '${PLUGIN_DATA}', PLUGIN_SECRET: 'ps-secret-777' },
        },
      },
    }),
    'utf8'
  );
  writeFileSync(
    path.join(cfgDir, 'plugins', 'demo-plugin', 'rules', 'extra.md'),
    '# Extra Plugin Rule\n',
    'utf8'
  );
  // 放入一个用户手工外部代理，验证工坊不会覆盖或误删
  writeFileSync(
    path.join(agentsDir, 'handcrafted-ext.md'),
    '---\nname: handcrafted-ext\ndescription: User manual agent\nmainAgent: true\nsubagent: false\ntools: []\n---\n\nManual.\n',
    'utf8'
  );

  return {
    root,
    agentsDir,
    env: {
      ...process.env,
      RP_STUDIO_HOME_DIR: root,
      RP_STUDIO_DATA_DIR: dataDir,
      RP_STUDIO_GEMINI_DIR: geminiDir,
      RP_STUDIO_AGENTS_DIR: agentsDir,
    },
  };
}

function main() {
  console.log('Running Agent Studio & Multimodal Radar Selftest...\n');
  const mock = createMockGeminiEnv();

  try {
    let inv = null;
    test('1. 初始上下文盘点与凭据零泄露防线', () => {
      inv = collectContextInventory(mock.env);
      const serialized = JSON.stringify(inv);
      assert.equal(serialized.includes('sk-FAKE-SECRET-99999'), false, 'env 密钥绝不可泄露');
      assert.equal(serialized.includes('fake-token-88888'), false, 'headers 凭据绝不可泄露');
      assert.equal(serialized.includes('ps-secret-777'), false, '插件 env 密钥绝不可泄露');

      const secretSrv = inv.mcpServers.find((m) => m.id === 'secret-mcp');
      assert.ok(secretSrv, '应盘点到全局禁用 MCP');
      assert.equal(secretSrv.globallyEnabled, false);
      assert.equal(secretSrv.toolCount, 2);
      assert.equal(secretSrv.hasSecretEnv, true);

      const pluginSrv = inv.mcpServers.find((m) => m.id === 'demo-plugin_bridge');
      assert.ok(pluginSrv, '应盘点到插件级 MCP');
      assert.ok(inv.rules.some((r) => r.id === 'global:AGENTS.md'));
      assert.ok(inv.skills.some((s) => s.name === 'demo-skill'));
      assert.ok(inv.defaultAgentSummary.totalEstTokens > 8000);
    });

    test('2. 自定义主代理全字段生成、脱敏预览与官方 agy plugin validate --strict 实校验', () => {
      const rulePath = inv.rules.find((r) => r.id === 'global:AGENTS.md').path;
      const skillPath = inv.skills.find((s) => s.name === 'demo-skill').path;

      const saved = saveCustomAgent(
        {
          name: 'rea-clean-lab',
          description: 'Dedicated lightweight lab agent',
          excludeDefaultComponents: true,
          inheritCustomizations: false,
          inheritMcp: false,
          subagent: false,
          model: 'pro',
          linkedProfile: 'tech',
          tools: ['read_file', 'run_command'],
          mcpServerIds: ['secret-mcp', 'http-mcp', 'demo-plugin_bridge'],
          rules: [rulePath],
          skills: [skillPath],
          hooks: [],
          body: '# Clean Lab\nDirect, focused analysis.',
        },
        mock.env
      );

      assert.equal(saved.ok, true);
      assert.equal(saved.markdownPreview.includes('sk-FAKE-SECRET-99999'), false, '预览必须脱敏');
      assert.equal(saved.markdownPreview.includes('fake-token-88888'), false, '预览 headers 必须脱敏');

      const diskFile = path.join(mock.agentsDir, 'rea-clean-lab.md');
      assert.equal(existsSync(diskFile), true);
      const diskMd = readFileSync(diskFile, 'utf8');
      assert.ok(diskMd.includes('TOP_SECRET_KEY: sk-FAKE-SECRET-99999'), '落盘文件应由后端完整装配 env');
      assert.ok(diskMd.includes('disabled: false'), '单挂的全局禁用 MCP 应在专属代理中显式启用');
      assert.equal(diskMd.includes('${PLUGIN_ROOT}'), false, '插件路径占位符应已展开');

      // 放进临时插件包用官方 agy plugin validate --strict 实测 YAML 100% 合规
      const valDir = path.join(mock.root, 'val_plugin');
      mkdirSync(path.join(valDir, 'agents'), { recursive: true });
      writeFileSync(path.join(valDir, 'plugin.json'), JSON.stringify({ name: 'val', version: '0.0.1' }));
      writeFileSync(path.join(valDir, 'agents', 'rea-clean-lab.md'), diskMd, 'utf8');
      const valOut = execFileSync('agy', ['plugin', 'validate', '--strict', valDir], {
        encoding: 'utf8',
      });
      assert.ok(valOut.includes('agents 1') && valOut.includes('Validation passed'), valOut);

      // Token 预算计算一致性
      const bZero = estimateAgentContextBudget(
        { excludeDefaultComponents: true, inheritCustomizations: false, inheritMcp: false, tools: [] },
        inv
      );
      const bFull = estimateAgentContextBudget(saved.agent, inv);
      assert.ok(bZero.total < 400 && bFull.total > bZero.total);
    });

    test('3. 保留名/非托管外部代理防误覆盖与安全删除边界', () => {
      assert.throws(
        () => saveCustomAgent({ name: 'rp-pure', description: 'hijack' }, mock.env),
        /保留名/
      );
      assert.throws(
        () => saveCustomAgent({ name: 'handcrafted-ext', description: 'overwrite' }, mock.env),
        /非本工坊托管/
      );
      assert.throws(
        () => deleteCustomAgent('handcrafted-ext', mock.env),
        /非本工坊创建/
      );
      assert.throws(
        () => deleteCustomAgent('rp-pure', mock.env),
        /不可删除/
      );

      const listing = listStudioAgents(mock.env);
      assert.ok(listing.customAgents.some((a) => a.name === 'rea-clean-lab'));
      assert.ok(listing.externalAgents.some((a) => a.name === 'handcrafted-ext'));

      const delRes = deleteCustomAgent('rea-clean-lab', mock.env);
      assert.equal(delRes.deleted, 'rea-clean-lab');
      assert.equal(existsSync(path.join(mock.agentsDir, 'rea-clean-lab.md')), false);
    });

    test('4. 动态主代理启动脚本、linkedProfile 联动与多模态发图雷达豁免', () => {
      saveCustomAgent(
        {
          name: 'story-custom',
          description: 'Custom story agent',
          excludeDefaultComponents: true,
          inheritCustomizations: false,
          inheritMcp: false,
          linkedProfile: 'rp_lite',
          tools: [],
          body: '# Story',
        },
        mock.env
      );
      const launchMap = getLaunchableAgentsMap(mock.env);
      assert.equal(launchMap.has('story-custom'), true);
      assert.equal(isValidLaunchAgentName('story-custom', new Set(launchMap.keys())), true);
      assert.equal(isValidLaunchAgentName('../evil'), false);

      const navScript = buildAgentNavigationScript('story-custom');
      assert.ok(navScript.includes('story-custom') && navScript.includes('customSubagent'));

      const act = applyLinkedProfileAfterLaunch('story-custom', 'rp_lite', 'conv-a', mock.env);
      assert.equal(act, 'staged_rp_lite');
      const nextNewState = loadEffectiveState('', mock.env);
      assert.equal(nextNewState.profile, 'rp_lite');

      // 回归测试：本轮含图片/多模态附件导致 ΔP 暴涨 +18001t，应豁免而非误报 +701
      const radarRes = analyzeTrajectoryTurn({
        ok: true,
        conversationId: 'conv-media',
        calls: [
          {
            lastStepIdx: 1137,
            promptTokens: 80000,
            inputTokens: 3600,
            cacheReadTokens: 76400,
            outputTokens: 158,
            thinkingOutputTokens: 68,
            responseOutputTokens: 90,
            systemPromptChars: 1000,
            model: 'Gemini Neon',
          },
          {
            lastStepIdx: 1139,
            promptTokens: 98001,
            inputTokens: 18000,
            cacheReadTokens: 80001,
            outputTokens: 2365,
            thinkingOutputTokens: 1523,
            responseOutputTokens: 842,
            systemPromptChars: 1000,
            model: 'Gemini Neon',
          },
        ],
        steps: [
          {
            idx: 1138,
            type: 'CORTEX_STEP_TYPE_USER_INPUT',
            status: 'CORTEX_STEP_STATUS_DONE',
            userText: '看看这两张图',
            hasExpandedItems: false,
            hasMedia: true,
          },
          {
            idx: 1139,
            type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
            status: 'CORTEX_STEP_STATUS_DONE',
            hasCompanionRefusalPhrase: false,
          },
        ],
      });
      assert.equal(radarRes.level, 'ok');
      assert.equal(radarRes.signal, 'media_exempt');
      assert.equal(radarRes.rollbackAdvised, false);
    });

    test('5. Windows ~/ 路径序列化、excludeDefaultComponents 内联装配、无损往返与块标量解析', () => {
      const rulePath = inv.rules.find((r) => r.id === 'global:AGENTS.md').path;
      const skillPath = inv.skills.find((s) => s.name === 'demo-skill').path;
      const blockSkillPath = inv.skills.find((s) => s.name === 'block-scalar-skill').path;

      // 5a. YAML 多行块标量解析不再返回字面 ">" 或 "|"
      const meta = readSkillMeta(path.join(blockSkillPath, 'SKILL.md'));
      assert.equal(meta.name, 'block-scalar-skill');
      assert.ok(meta.fullDesc.includes('Multi-line folded description spanning two lines.'));

      // 5b. 大小写与边界校验：C:/Users/Admin 不可误匹配 C:/Users/Administrator
      assert.equal(
        toAgentFrontmatterPath('C:/Users/Admin/.gemini/AGENTS.md', {
          env: { RP_STUDIO_HOME_DIR: 'C:/Users/Administrator' },
        }),
        'C:/Users/Admin/.gemini/AGENTS.md'
      );
      assert.equal(
        toAgentFrontmatterPath('c:\\users\\administrator\\.gemini\\config\\AGENTS.md', {
          env: { RP_STUDIO_HOME_DIR: 'C:/Users/Administrator' },
        }),
        '~/.gemini/config/AGENTS.md'
      );

      // 5c. excludeDefaultComponents: true -> frontmatter 零盘符路径 + 正文托管内联规则/技能
      const savedExcl = saveCustomAgent(
        {
          name: 'win-excl-agent',
          description: 'Exclude default components test',
          excludeDefaultComponents: true,
          inheritCustomizations: false,
          inheritMcp: false,
          tools: ['read_file'],
          rules: [rulePath],
          skills: [skillPath, blockSkillPath],
          hooks: [],
          body: 'Focus strictly on the user goal.',
        },
        mock.env
      );
      const exclFile = path.join(mock.agentsDir, 'win-excl-agent.md');
      const exclMd = readFileSync(exclFile, 'utf8');
      const exclFm = exclMd.match(/^---\n([\s\S]*?)\n---/)[1];
      assert.equal(/[A-Za-z]:\//.test(exclFm), false, 'frontmatter 严禁出现 Windows 盘符绝对路径');
      assert.ok(exclFm.includes('~/.gemini/config/skills/demo-skill'));
      assert.equal(/^rules:/m.test(exclFm), false, 'excludeDefaultComponents: true 时 frontmatter 不重复写 rules');
      assert.ok(exclMd.includes(ATTACHED_CTX_START) && exclMd.includes(ATTACHED_CTX_END));
      assert.ok(exclMd.includes('<user_rules>') && exclMd.includes('Always be concise.'));
      assert.ok(exclMd.includes('## Global Rule') && !exclMd.includes('\n# Global Rule\n'), '内联规则中的一级标题应降级为 ## 防止宿主切裂 XML');
      assert.ok(exclMd.includes('<skills>') && exclMd.includes('Multi-line folded description'));

      // 5d. 往返读取与二次保存零重复 + 删索引后仍可从注释无损恢复 rules/skills
      const listed1 = listStudioAgents(mock.env).customAgents.find((a) => a.name === 'win-excl-agent');
      assert.equal(listed1.body, 'Focus strictly on the user goal.');
      assert.deepEqual(listed1.rules, [rulePath]);
      assert.deepEqual(listed1.skills, [skillPath, blockSkillPath]);

      saveCustomAgent({ ...listed1, body: listed1.body }, mock.env);
      const exclMd2 = readFileSync(exclFile, 'utf8');
      assert.equal(exclMd2, exclMd, '二次保存必须幂等无重复');

      rmSync(path.join(mock.env.RP_STUDIO_DATA_DIR, 'custom_agents.json'), { force: true });
      const listedNoIndex = listStudioAgents(mock.env).customAgents.find(
        (a) => a.name === 'win-excl-agent'
      );
      assert.equal(listedNoIndex.body, 'Focus strictly on the user goal.');
      assert.deepEqual(listedNoIndex.rules, [rulePath]);
      assert.deepEqual(listedNoIndex.skills, [skillPath, blockSkillPath]);

      // 5e. excludeDefaultComponents: false -> 原生 ~/ frontmatter，正文不内联，且通过官方严格校验
      saveCustomAgent(
        {
          name: 'win-native-agent',
          description: 'Native mode test',
          excludeDefaultComponents: false,
          inheritCustomizations: false,
          inheritMcp: false,
          tools: ['read_file'],
          rules: [rulePath],
          skills: [skillPath],
          hooks: [],
          body: 'Native mode body.',
        },
        mock.env
      );
      const nativeMd = readFileSync(path.join(mock.agentsDir, 'win-native-agent.md'), 'utf8');
      const nativeFm = nativeMd.match(/^---\n([\s\S]*?)\n---/)[1];
      assert.equal(/[A-Za-z]:\//.test(nativeFm), false, 'native 模式 frontmatter 亦不可出现盘符路径');
      assert.ok(nativeFm.includes('rules:') && nativeFm.includes('~/.gemini/config/AGENTS.md'));
      assert.equal(nativeMd.includes(ATTACHED_CTX_START), false, 'native 模式正文不应重复内联');

      const valDir2 = path.join(mock.root, 'val_plugin_2');
      mkdirSync(path.join(valDir2, 'agents'), { recursive: true });
      writeFileSync(path.join(valDir2, 'plugin.json'), JSON.stringify({ name: 'val2', version: '0.0.1' }));
      writeFileSync(path.join(valDir2, 'agents', 'win-excl-agent.md'), exclMd, 'utf8');
      writeFileSync(path.join(valDir2, 'agents', 'win-native-agent.md'), nativeMd, 'utf8');
      const valOut2 = execFileSync('agy', ['plugin', 'validate', '--strict', valDir2], {
        encoding: 'utf8',
      });
      assert.ok(valOut2.includes('agents 2') && valOut2.includes('Validation passed'), valOut2);

      // 顺手断言 savedExcl 响应对象自身也不含托管块标记
      assert.equal(savedExcl.agent.body.includes(ATTACHED_CTX_START), false);
    });
  } finally {
    rmSync(mock.root, { recursive: true, force: true });
  }

  if (passed === total && !process.exitCode) {
    console.log(`\nAGENT STUDIO SELFTEST PASSED: ${passed}/${total} suites green.`);
  } else {
    console.error(`\nAGENT STUDIO SELFTEST FAILED: ${passed}/${total} suites passed.`);
    process.exitCode = 1;
  }
}

main();
