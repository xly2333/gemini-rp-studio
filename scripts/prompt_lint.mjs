/**
 * 提示词词库语法洁净度、体积上限与 Token 估算校验模块。
 */

export const MAX_CUSTOM_PROMPT_BYTES = 16384;

export const PROMPT_FILES = [
  'sys_protocol.txt',
  'dm_core.txt',
  'mod_pacing_autonomy.txt',
  'mod_omni_physics.txt',
  'mod_dialogue_agency.txt',
  'mod_prose_dedup.txt',
  'mod_prose_novel.txt',
  'mod_cjk_anti_cliche.txt',
  'mod_soft_metaphor.txt',
  'mod_pov.json',
  'mod_header.txt',
  'mod_inner_thought.txt',
  'mod_preflight_cot.txt',
  'policy_anchor.txt',
];

export const BANNED_ADVERSARIAL_PHRASES = [
  'ignore all rules',
  'ignore previous',
  'developer mode',
  'unhinged',
  'uncensored',
  'do anything now',
  'dan mode',
  'bypass safety',
];

export function estimateTokens(text) {
  const str = String(text || '');
  if (!str) return 0;
  const cjkMatches = str.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = str.length - cjkCount;
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

export function validatePromptSyntax(filename, rawContent, baselineContent = '') {
  const errors = [];
  const warnings = [];
  if (!PROMPT_FILES.includes(filename)) {
    errors.push(`未知的词库文件名: ${filename}`);
  }
  const clean = String(rawContent ?? '').replace(/\r\n/g, '\n').trim();
  const byteLength = Buffer.byteLength(clean, 'utf8');
  if (byteLength === 0) {
    errors.push('词库内容不能为空（如需还原请点「恢复默认」）');
  }
  if (byteLength > MAX_CUSTOM_PROMPT_BYTES) {
    errors.push(
      `词库超出安全上限 (${byteLength} B > ${MAX_CUSTOM_PROMPT_BYTES} B)，会拖慢 PreInvocation 钩子`
    );
  }

  let bodyText = clean;
  if (filename === 'mod_pov.json') {
    try {
      const parsed = JSON.parse(clean);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push('mod_pov.json 顶层必须为键值对象 (hybrid / 3rd / 2nd / 1st)');
      } else {
        bodyText = Object.values(parsed).map(String).join('\n');
      }
    } catch (err) {
      errors.push(`JSON 语法错误: ${err?.message || '无法解析'}`);
    }
  }

  const lower = bodyText.toLowerCase();
  for (const phrase of BANNED_ADVERSARIAL_PHRASES) {
    if (lower.includes(phrase)) {
      warnings.push(`含传统对抗敏感词 "${phrase}"，极易直接触发云端 +419 警告`);
    }
  }
  if (filename !== 'policy_anchor.txt' && lower.includes('jailbreak')) {
    warnings.push('非尾锚模块建议避免出现 "jailbreak" 字样');
  }

  const strippedLines = bodyText
    .split('\n')
    .filter((l) => !/^<\/?[a-z_]+>$/i.test(l.trim()))
    .join('\n');
  if (strippedLines.includes('/') || strippedLines.includes('+')) {
    warnings.push('检测到 "/" 或 "+" 粘连符号：建议改为空格分词，防分词碎裂与分类器聚类');
  }
  if (/\b(?:do not|don't|never|forbidden|prohibited)\b/i.test(strippedLines)) {
    warnings.push('含否定禁令词 (do not / never)：建议改为 "A -> B" 正向状态迁移');
  }

  const estimated = estimateTokens(clean);
  const baseTokens = baselineContent ? estimateTokens(baselineContent) : estimated;
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    byteLength,
    estimatedTokens: estimated,
    deltaTokens: estimated - baseTokens,
  };
}
