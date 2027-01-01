/**
 * 官方默认主代理「原壳换芯」配置编译器 (Default Agent Swap Profile Builder)。
 * 动态读取任意已安装主代理的 .md 配置，编译出：
 * - 单模型分支载荷 (customAgentSpec.customAgent，精准裁剪工具并补齐 /compact 与按门控内置子代理)
 * - 折叠 Orchestrator (Plan & Execute) 与旧会话降级载荷 (orcPromptCustomization，保骨架砍冗余且去重 AGENTS.md)
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { stripAttachedContextBlock } from '../../scripts/agent_context_attach.mjs';
import { listStudioAgents } from '../../scripts/agent_factory.mjs';

export const VALID_SWAP_TARGET_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export const DEFAULT_SWAP_REMOVE_SECTIONS = Object.freeze([
  'artifacts',
  'conversation_transcript',
  'guidelines',
  'work_efficiently',
  'communication_style',
  'slash_commands',
  'messaging',
  'featured_plugins',
]);

const RESERVED_SWAP_TARGETS = new Set(['main', 'default', 'off', 'none']);
const DEFAULT_SUBAGENTS_TEXT =
  '## 内置子代理协作\n- browser/research/image-generator/self 按需通过 invoke_subagent 派发，续聊优先复用 send_message。';

function normalizeLf(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
}

function extractSubagentSection(coreBody) {
  const re = /(^|\n)## (?:内置子代理协作|子代理)[^\n]*\n[\s\S]*?(?=\n## |\s*$)/;
  const match = re.exec(coreBody);
  if (!match) {
    return { sectionText: DEFAULT_SUBAGENTS_TEXT, strippedBody: coreBody };
  }
  const fullMatch = match[0];
  const leading = match[1] || '';
  const sectionText = fullMatch.slice(leading.length).trim();
  const start = match.index + leading.length;
  const end = match.index + fullMatch.length;
  const strippedBody = `${coreBody.slice(0, start)}\n${coreBody.slice(end)}`
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { sectionText: sectionText || DEFAULT_SUBAGENTS_TEXT, strippedBody };
}

export function sanitizeSwapTarget(raw) {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!cleaned || RESERVED_SWAP_TARGETS.has(cleaned)) return '';
  if (!VALID_SWAP_TARGET_RE.test(cleaned)) return '';
  return cleaned;
}

export function buildDefaultSwapProfile(targetName, env = process.env) {
  const target = sanitizeSwapTarget(targetName);
  if (!target) return null;

  const {
    builtinTemplates = [],
    customAgents = [],
    externalAgents = [],
  } = listStudioAgents(env) || {};
  const allAgents = [...customAgents, ...builtinTemplates, ...externalAgents];
  const agent = allAgents.find((a) => String(a?.name || '').toLowerCase() === target);
  if (!agent) return null;

  let fullBody = '';
  if (agent.filePath && existsSync(agent.filePath)) {
    const rawFile = normalizeLf(readFileSync(agent.filePath, 'utf8'));
    fullBody = rawFile.replace(/^---\n[\s\S]*?\n---\n?/, '');
  } else {
    fullBody = normalizeLf(agent.body || '');
  }

  const coreBody = String(stripAttachedContextBlock(fullBody) || '').trim();
  const skillsMatch = /<skills>[\s\S]*?<\/skills>/i.exec(fullBody);
  const skillsText = skillsMatch ? skillsMatch[0] : '';

  const rawTools = Array.isArray(agent.tools) ? agent.tools : [];
  const tools = Array.from(
    new Set(rawTools.map((t) => String(t || '').trim()).filter(Boolean))
  );
  const hasSubagentTool = tools.includes('invoke_subagent');

  let subagentsText = '';
  let identityText = coreBody;
  if (hasSubagentTool) {
    const extracted = extractSubagentSection(coreBody);
    subagentsText = extracted.sectionText;
    identityText = extracted.strippedBody;
  }
  if (!identityText) {
    identityText = coreBody || fullBody.trim() || String(agent.description || target);
  }

  const fallbackPrompt = fullBody.trim() || String(agent.description || target);
  const customAgentSpec = {
    customAgent: {
      excludeDefaultComponents: Boolean(agent.excludeDefaultComponents ?? true),
      toolNames: tools,
      preInvocationHooks: ['context_summary'],
      systemPromptSections: [
        {
          title: 'System Prompt',
          content: fallbackPrompt,
        },
      ],
    },
    ...(hasSubagentTool
      ? {
          agents: {
            builtinAgentNames: ['browser', 'research', 'image-generator', 'self'],
            inheritUser: true,
          },
        }
      : {}),
    ...(agent.inheritCustomizations ? { skills: { inheritUser: true } } : {}),
  };

  const replacePromptSections = [
    { title: 'identity', content: identityText },
    { title: 'subagents', content: subagentsText },
  ];
  if (skillsText) {
    replacePromptSections.push({ title: 'skills', content: skillsText });
  }

  const orcPromptCustomization = {
    removePromptSections: [...DEFAULT_SWAP_REMOVE_SECTIONS],
    replacePromptSections,
  };

  const orcTools = Array.from(new Set([...tools, 'enter_plan_mode', 'exit_plan_mode']));
  const orcMixinConfig = {
    promptSections: [
      { custom: { title: 'System Prompt', content: fallbackPrompt } },
      { builtinName: 'plan_execute_protocol' },
    ],
    tools: orcTools.map((name) => ({ name, builtin: true })),
    preInvocationHooks: [
      { name: 'context_summary', builtin: true },
      { name: 'plan_mode_review', builtin: true },
    ],
    preToolHooks: [{ name: 'plan_mode_gate', builtin: true }],
  };

  const profileHash = createHash('sha256')
    .update(JSON.stringify({ target, customAgentSpec, orcMixinConfig, orcPromptCustomization }))
    .digest('hex')
    .slice(0, 12);

  return {
    target,
    description: String(agent.description || target),
    source: String(agent.source || 'managed'),
    toolCount: tools.length,
    hasSubagentTool,
    profileHash,
    customAgentSpec,
    orcMixinConfig,
    orcPromptCustomization,
  };
}
