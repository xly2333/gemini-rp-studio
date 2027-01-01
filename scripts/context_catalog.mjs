/**
 * 本机上下文目录常量、路径解析与 MCP 原始目录采集器。
 *
 * 安全红线：
 * 1. collectRawMcpCatalog() 仅限后端本地装配 ~/.gemini/config/agents/*.md 使用；
 * 2. 对外序列化或返回前端前必须剥离 rawConfig / env / headers。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { estimateTokens } from './core_state.mjs';

export const HOST_FIXED_OVERHEAD = [
  {
    id: 'manage_task',
    label: '保底工具 manage_task',
    estTokens: 180,
    desc: '宿主 language_server 强制保留的唯一后台任务句柄工具（无文件/终端能力，不影响文风）',
  },
  {
    id: 'user_envelope',
    label: '每轮消息 XML 外壳',
    estTokens: 80,
    desc: '<USER_REQUEST> 与 <ADDITIONAL_METADATA>（本机时间，首次切模型时附带设置变更提示）',
  },
];

export const DEFAULT_SYSTEM_COMPONENTS = [
  { id: 'identity', label: '<identity> & <guidelines>', estTokens: 1200, desc: '官方默认助手身份定位与基础行为准则' },
  { id: 'artifacts', label: '<artifacts> & <communication_style>', estTokens: 1150, desc: '工件格式、Mermaid/KaTeX 排版与响应风格' },
  { id: 'workflow', label: '<work_efficiently> & <slash_commands>', estTokens: 950, desc: '并行批处理策略与内置斜杠命令推荐指引' },
  { id: 'subagents', label: '<subagents> & <messaging>', estTokens: 1650, desc: '内置子代理（browser/research/self/image）与异步消息协议' },
  { id: 'marketplace', label: '<featured_plugins> & <user_information>', estTokens: 1250, desc: '官方插件市场货架推荐与工作区环境信息' },
];

export const BUILTIN_TOOL_GROUPS = [
  { id: 'files', label: '文件读写' },
  { id: 'exec', label: '终端与任务' },
  { id: 'agents', label: '多代理编排' },
  { id: 'web', label: '联网与定时' },
  { id: 'ui', label: '交互与生态' },
];

export const BUILTIN_TOOL_CATALOG = [
  { name: 'read_file', group: 'files', label: '读取文件', desc: '读取文本、图片、PDF、表格与音视频文件', estTokens: 520 },
  { name: 'write_file', group: 'files', label: '写入/新建文件', desc: '创建新文件、覆盖或追加写入（含工件元数据）', estTokens: 240 },
  { name: 'edit_file', group: 'files', label: '精准局部编辑', desc: '按精确文本匹配做单处或多处替换', estTokens: 230 },
  { name: 'run_command', group: 'exec', label: '运行终端命令', desc: '在 Windows PowerShell 中执行命令或拉起后台任务', estTokens: 320 },
  { name: 'manage_task', group: 'exec', label: '后台任务管理', desc: '查看、输入或终止后台命令与定时任务（宿主保底始终保留）', estTokens: 180 },
  { name: 'invoke_subagent', group: 'agents', label: '派发子代理', desc: '启动内置或自定义子代理（含 browser / research / image）', estTokens: 280 },
  { name: 'define_subagent', group: 'agents', label: '动态定义子代理', desc: '在会话内临时定义新子代理类型', estTokens: 140 },
  { name: 'manage_subagents', group: 'agents', label: '管理子代理', desc: '列出或终止已派发的直接子代理', estTokens: 110 },
  { name: 'send_message', group: 'agents', label: '代理间发信', desc: '向运行中的子代理或父代理传递消息', estTokens: 80 },
  { name: 'run_workflow', group: 'agents', label: 'Python 工作流编排', desc: '运行多阶段并行编排的 Python workflow 脚本', estTokens: 210 },
  { name: 'swarm', group: 'agents', label: 'Swarm 蜂群协作', desc: '在显式 /swarm 会话内管理共享看板工人', estTokens: 420 },
  { name: 'search_web', group: 'web', label: '联网网页搜索', desc: '实时检索网络信息并返回带引用的摘要', estTokens: 90 },
  { name: 'schedule', group: 'web', label: '定时与轮询任务', desc: '创建一次性计时器或 5 段 Cron 周期调度', estTokens: 230 },
  { name: 'ask_question', group: 'ui', label: '多选题询问卡片', desc: '向用户弹出结构化选择题确认需求', estTokens: 130 },
  { name: 'update_focus', group: 'ui', label: '更新状态栏摘要', desc: '在工具折叠期间更新实时工作焦点提示', estTokens: 120 },
  { name: 'update_steps', group: 'ui', label: '更新步骤清单', desc: '展示与推进 3–12 步实时进度检查表', estTokens: 210 },
  { name: 'search_marketplace', group: 'ui', label: '搜索插件市场', desc: '按关键词检索 Antigravity 官方与合作插件', estTokens: 220 },
  { name: 'list_plugin_accounts', group: 'ui', label: '查看插件账号', desc: '列出已安装插件的登录与多账号状态', estTokens: 150 },
];

export const TOOL_PRESETS = {
  zero: { label: '零工具纯聊', tools: [] },
  worldbook: { label: '世界书读写', tools: ['read_file', 'write_file', 'edit_file'] },
  research: { label: '只读调研', tools: ['read_file', 'search_web', 'ask_question', 'update_focus'] },
  coding: {
    label: '精简编程',
    tools: ['read_file', 'write_file', 'edit_file', 'run_command', 'search_web', 'update_focus', 'update_steps'],
  },
  full: { label: '全部 18 工具', tools: BUILTIN_TOOL_CATALOG.map((t) => t.name) },
};

export const KNOWN_MCP_SUMMARIES = {
  rea: 'Reverse Engineer Anything 逆向分析引擎（静态反编译、Frida/GDB/Rizin、APK/固件/Web 包分析）',
  'gws-drive': 'Google Drive 云端文件读写、搜索、共享与修订管理',
  'usage-monitor_host': 'Antigravity 用量与速度监控面板桥接服务',
  'gemini-api_gemini-api-docs': 'Gemini 官方 API 文档实时检索',
  'google-cloud-developer_developer-knowledge': 'Google Cloud 开发者知识库检索',
  'google-developer-knowledge_knowledge': 'Google 官方开发者文档知识库',
};

export function toPosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

export function normalizePathKey(p) {
  const raw = toPosixPath(String(p || '').trim());
  if (!raw) return '';
  if (/^[A-Za-z]:\//.test(raw)) {
    let norm = toPosixPath(path.win32.normalize(raw));
    if (norm.length > 3) norm = norm.replace(/\/+$/, '');
    return norm.toLowerCase();
  }
  let norm = path.posix.normalize(raw);
  if (norm.length > 1) norm = norm.replace(/\/+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export function resolveGeminiDir(env = process.env) {
  if (env.RP_STUDIO_GEMINI_DIR && String(env.RP_STUDIO_GEMINI_DIR).trim()) {
    return path.resolve(String(env.RP_STUDIO_GEMINI_DIR).trim());
  }
  if (env.ANTIGRAVITY_GEMINI_DIR && String(env.ANTIGRAVITY_GEMINI_DIR).trim()) {
    return path.resolve(String(env.ANTIGRAVITY_GEMINI_DIR).trim());
  }
  return path.join(homedir(), '.gemini');
}

export function resolveGlobalAgentsDir(env = process.env) {
  if (env.RP_STUDIO_AGENTS_DIR && String(env.RP_STUDIO_AGENTS_DIR).trim()) {
    return path.resolve(String(env.RP_STUDIO_AGENTS_DIR).trim());
  }
  return path.join(resolveGeminiDir(env), 'config', 'agents');
}

export function safeReadJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function safeListDir(dirPath) {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function safeFileBytes(filePath) {
  try {
    return statSync(filePath).size;
  } catch {
    return 0;
  }
}

export function expandPluginPlaceholders(val, pluginRoot, pluginData) {
  if (typeof val === 'string') {
    return val
      .replace(/\$\{PLUGIN_ROOT\}/g, toPosixPath(pluginRoot))
      .replace(/\$\{PLUGIN_DATA\}/g, toPosixPath(pluginData));
  }
  if (Array.isArray(val)) {
    return val.map((item) => expandPluginPlaceholders(item, pluginRoot, pluginData));
  }
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = expandPluginPlaceholders(v, pluginRoot, pluginData);
    }
    return out;
  }
  return val;
}

export function countMcpSchemaTools(geminiDir, serverName) {
  const dir = path.join(geminiDir, 'antigravity', 'mcp', serverName);
  const files = safeListDir(dir).filter((d) => d.isFile() && d.name.endsWith('.json'));
  return files.length;
}

function parseYamlInlineScalar(raw) {
  const t = String(raw || '').trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  return t;
}

export function readSkillMeta(skillMdPath) {
  try {
    const raw = readFileSync(skillMdPath, 'utf8');
    const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const norm = clean.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const fm = norm.match(/^---\n([\s\S]*?)\n---/);
    if (!fm) return { name: '', desc: '', fullDesc: '', estTokens: 45 };
    const lines = fm[1].split('\n');

    let name = '';
    let fullDesc = '';
    let hasDesc = false;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const nameMatch = line.match(/^name:\s*(.+)$/);
      if (nameMatch && !name) {
        name = String(parseYamlInlineScalar(nameMatch[1])).trim();
        continue;
      }

      const descMatch = line.match(/^description:\s*(.*)$/);
      if (!descMatch || hasDesc) continue;
      hasDesc = true;

      const rest = descMatch[1].trim();
      const blockScalarMatch = rest.match(/^([>|])(?:([-+])([1-9])?|([1-9])([-+])?)?(?:\s+#.*)?$/);
      if (blockScalarMatch) {
        const style = blockScalarMatch[1];
        const chomp = blockScalarMatch[2] || blockScalarMatch[5] || '';
        const explicitIndent = Number(blockScalarMatch[3] || blockScalarMatch[4] || 0);
        const collected = [];
        let baseIndent = explicitIndent > 0 ? explicitIndent : -1;
        let lastIdx = i;

        for (let j = i + 1; j < lines.length; j += 1) {
          const nextLine = lines[j];
          if (nextLine.trim() === '') {
            collected.push('');
            lastIdx = j;
            continue;
          }
          const indentMatch = nextLine.match(/^(\s+)/);
          const indent = indentMatch ? indentMatch[1].length : 0;
          if (indent <= 0) break;
          if (baseIndent === -1) baseIndent = indent;
          if (indent < baseIndent) break;
          collected.push(nextLine.slice(baseIndent));
          lastIdx = j;
        }

        if (chomp !== '+') {
          while (collected.length > 0 && collected[collected.length - 1] === '') {
            collected.pop();
          }
        }

        if (style === '|') {
          fullDesc = collected.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
        } else {
          const folded = [];
          let paragraph = [];
          for (const entry of collected) {
            if (entry === '') {
              if (paragraph.length > 0) {
                folded.push(paragraph.join(' '));
                paragraph = [];
              }
              folded.push('');
            } else if (/^\s+/.test(entry)) {
              if (paragraph.length > 0) {
                folded.push(paragraph.join(' '));
                paragraph = [];
              }
              folded.push(entry);
            } else {
              paragraph.push(entry.trim());
            }
          }
          if (paragraph.length > 0) {
            folded.push(paragraph.join(' '));
          }
          fullDesc = folded.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        }
        i = lastIdx;
        continue;
      }

      if (
        (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) ||
        (rest.startsWith("'") && rest.endsWith("'") && rest.length >= 2)
      ) {
        fullDesc = String(parseYamlInlineScalar(rest));
        continue;
      }

      const parts = rest ? [rest] : [];
      let lastIdx = i;
      for (let j = i + 1; j < lines.length; j += 1) {
        const nextLine = lines[j];
        if (nextLine.trim() === '') {
          lastIdx = j;
          continue;
        }
        if (!/^\s+/.test(nextLine)) break;
        parts.push(nextLine.trim());
        lastIdx = j;
      }
      fullDesc = parts.join(' ').trim();
      i = lastIdx;
    }

    return {
      name,
      desc: fullDesc.slice(0, 140),
      fullDesc,
      estTokens: Math.max(24, estimateTokens(fullDesc) + 18),
    };
  } catch {
    return { name: '', desc: '', fullDesc: '', estTokens: 45 };
  }
}

function normalizeSecretMap(mapObj) {
  if (!mapObj || typeof mapObj !== 'object' || Array.isArray(mapObj)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(mapObj)) {
    if (v === undefined || v === null) continue;
    out[String(k)] = String(v);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 后端内部专用：收集本机全部 MCP 原始定义（含 env/headers，绝不可直接序列化返回前端）。
 */
export function collectRawMcpCatalog(env = process.env) {
  const geminiDir = resolveGeminiDir(env);
  const cfgDir = path.join(geminiDir, 'config');
  const configJson = safeReadJson(path.join(cfgDir, 'config.json')) || {};
  const pluginToggles = configJson.plugins || {};
  const items = [];

  const globalMcp = safeReadJson(path.join(cfgDir, 'mcp_config.json'));
  if (globalMcp && globalMcp.mcpServers && typeof globalMcp.mcpServers === 'object') {
    for (const [name, def] of Object.entries(globalMcp.mcpServers)) {
      if (!def || typeof def !== 'object') continue;
      const toolCount = countMcpSchemaTools(geminiDir, name);
      const urlVal = def.url || def.serverUrl || '';
      const transport = urlVal ? 'http' : 'stdio';
      const globallyEnabled = !Boolean(def.disabled);
      const estTokens = toolCount > 0 ? Math.min(4800, toolCount * 28 + 30) : 60;
      const envMap = normalizeSecretMap(def.env);
      const headersMap = normalizeSecretMap(def.headers);
      items.push({
        id: name,
        name,
        source: 'global',
        sourceLabel: '全局 mcp_config.json',
        transport,
        toolCount,
        globallyEnabled,
        estimatedTokens: estTokens,
        summary: KNOWN_MCP_SUMMARIES[name] || (transport === 'http' ? `远程 HTTP MCP (${name})` : `本地 Stdio MCP (${name})`),
        hasSecretEnv: Boolean(envMap || headersMap),
        rawConfig: {
          name,
          command: typeof def.command === 'string' ? def.command : undefined,
          args: Array.isArray(def.args) ? def.args.map((a) => String(a)) : undefined,
          env: envMap,
          url: typeof urlVal === 'string' && urlVal ? urlVal : undefined,
          headers: headersMap,
        },
      });
    }
  }

  const pluginsDir = path.join(cfgDir, 'plugins');
  for (const ent of safeListDir(pluginsDir)) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(pluginsDir, ent.name);
    const mcp = safeReadJson(path.join(dir, 'mcp_config.json'));
    if (!mcp || !mcp.mcpServers || typeof mcp.mcpServers !== 'object') continue;
    const manifest = safeReadJson(path.join(dir, 'plugin.json')) || {};
    const pluginEnabled =
      pluginToggles[ent.name]?.enabled !== undefined
        ? Boolean(pluginToggles[ent.name].enabled)
        : !manifest.disabled;
    const pluginDataDir = path.join(geminiDir, 'antigravity', 'plugin_data', ent.name);

    for (const [srvName, rawDef] of Object.entries(mcp.mcpServers)) {
      if (!rawDef || typeof rawDef !== 'object') continue;
      const id = `${ent.name}_${srvName}`;
      const def = expandPluginPlaceholders(rawDef, dir, pluginDataDir);
      const toolCount =
        countMcpSchemaTools(geminiDir, id) || countMcpSchemaTools(geminiDir, srvName);
      const urlVal = def.url || def.serverUrl || '';
      const transport = urlVal ? 'http' : 'stdio';
      const globallyEnabled = pluginEnabled && !Boolean(def.disabled);
      const estTokens = toolCount > 0 ? Math.min(3600, toolCount * 28 + 30) : 45;
      const envMap = normalizeSecretMap(def.env);
      const headersMap = normalizeSecretMap(def.headers);
      items.push({
        id,
        name: id,
        source: `plugin:${ent.name}`,
        sourceLabel: `插件 ${manifest.displayName || ent.name}`,
        transport,
        toolCount,
        globallyEnabled,
        estimatedTokens: estTokens,
        summary:
          KNOWN_MCP_SUMMARIES[id] ||
          `插件 ${manifest.displayName || ent.name} 提供的 ${transport.toUpperCase()} MCP`,
        hasSecretEnv: Boolean(envMap || headersMap),
        rawConfig: {
          name: id,
          command: typeof def.command === 'string' ? def.command : undefined,
          args: Array.isArray(def.args) ? def.args.map((a) => String(a)) : undefined,
          env: envMap,
          url: typeof urlVal === 'string' && urlVal ? urlVal : undefined,
          headers: headersMap,
        },
      });
    }
  }

  return items;
}
