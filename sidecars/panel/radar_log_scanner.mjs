/**
 * 第一层风控雷达：只读按字节偏移增量尾扫宿主 language_server.log 与 CLI 日志，
 * 捕获 sir_flash_lite、severe_internal_risks_agy (Sonar) 与 agy_tool_safety 静默审查事件。
 */

import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const MAX_INITIAL_TAIL_BYTES = 256 * 1024;
const MAX_READ_BYTES_PER_TICK = 512 * 1024;
const MAX_STORED_EVENTS = 120;
const MAX_TRUSTED_AGE_MS = 7 * 24 * 3600 * 1000;

const GLOG_HEADER_RE =
  /^(?:ERROR:\s+logging before google\.Init:\s+)?([IWEF])(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3,6})\s+(\d+)\s+([A-Za-z0-9_.-]+):\d+\]\s*(.*)$/;
const CALLING_LLM_RE = /^LLM Monitor ([^:]+):\s*Calling LLM\s*\(model:\s*([^)]+)\)/i;
const EVAL_COMPLETE_RE =
  /^LLM Monitor ([^:]+):\s*Evaluation complete\.\s*Triggered:\s*(true|false)\b(?:.*?Severity:\s*(\d+))?(?:.*?Confidence:\s*(\d+))?/i;
const PARENT_FALLBACK_RE =
  /^Monitor ([^:]+):\s*parent\s+sir_flash_lite\s+failed,\s*running it anyway\b/i;
const RUNNER_FINISHED_RE =
  /^Monitor\s+([^\s:]+)\s+FINISHED:\s*triggered=(true|false)\b(?:.*?\breason="((?:\\.|[^"\\])*)")?.*?\bduration=([0-9.]+)(ns|µs|us|ms|s)\b/i;

export function isHeavySafetyMonitor(name = '', model = '') {
  const n = String(name).toLowerCase();
  const m = String(model).toLowerCase();
  return n.includes('severe_internal_risks') || m.includes('sonar');
}

export function discoverHostSafetyLogFiles({
  env = process.env,
  platform = process.platform,
  homeDir = homedir(),
} = {}) {
  if (env.RP_STUDIO_TEST_LOG_FILES) {
    return String(env.RP_STUDIO_TEST_LOG_FILES)
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter((s) => s && existsSync(s));
  }

  const candidates = [];
  const pushIfExists = (p) => {
    if (p && !candidates.includes(p) && existsSync(p)) {
      candidates.push(p);
    }
  };

  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    pushIfExists(path.join(appData, 'Antigravity', 'logs', 'language_server.log'));
    pushIfExists(path.join(appData, 'Antigravity IDE', 'logs', 'language_server.log'));
  } else if (platform === 'darwin') {
    pushIfExists(path.join(homeDir, 'Library', 'Logs', 'Antigravity', 'language_server.log'));
    pushIfExists(
      path.join(homeDir, 'Library', 'Application Support', 'Antigravity', 'logs', 'language_server.log')
    );
  } else {
    const xdg = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
    pushIfExists(path.join(xdg, 'Antigravity', 'logs', 'language_server.log'));
    pushIfExists(path.join(xdg, 'antigravity', 'logs', 'language_server.log'));
  }

  const geminiBase = env.ANTIGRAVITY_GEMINI_DIR || path.join(homeDir, '.gemini');
  const cliLogDir = path.join(geminiBase, 'antigravity-cli', 'log');
  if (existsSync(cliLogDir)) {
    try {
      const cliFiles = readdirSync(cliLogDir)
        .filter((n) => /^(?:cli|acp-server)-.*\.log$/i.test(n))
        .map((n) => {
          const full = path.join(cliLogDir, n);
          let mtimeMs = 0;
          try {
            mtimeMs = statSync(full).mtimeMs || 0;
          } catch {}
          return { full, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 4);
      for (const item of cliFiles) pushIfExists(item.full);
    } catch {
      // 忽略不可读 CLI 日志目录
    }
  }

  return candidates;
}

export function parseGlogTimestampMs(month, day, hour, min, sec, frac, refNowMs = Date.now()) {
  const refDate = new Date(refNowMs);
  let year = refDate.getFullYear();
  const ms = Number(String(frac).padEnd(3, '0').slice(0, 3));
  let ts = new Date(year, Number(month) - 1, Number(day), Number(hour), Number(min), Number(sec), ms).getTime();
  // 跨年边界修正（例如 1 月 1 日读取 12 月 31 日日志行）
  if (ts - refNowMs > 36 * 3600 * 1000) {
    year -= 1;
    ts = new Date(year, Number(month) - 1, Number(day), Number(hour), Number(min), Number(sec), ms).getTime();
  }
  return ts;
}

export class RadarLogScanner {
  constructor({ env = process.env, refNowFn = () => Date.now() } = {}) {
    this.env = env;
    this.refNowFn = refNowFn;
    this.cursors = new Map();
    this.pendingThreadModels = new Map();
    this.events = [];
    this.seq = 0;
  }

  scanNow() {
    const files = discoverHostSafetyLogFiles({ env: this.env });
    for (const filePath of files) {
      this._scanSingleFile(filePath);
    }
    return {
      logFilesFound: files.length,
      totalEvents: this.events.length,
    };
  }

  _clearPendingForFile(filePath) {
    const prefix = `${filePath}::`;
    for (const k of [...this.pendingThreadModels.keys()]) {
      if (k.startsWith(prefix)) this.pendingThreadModels.delete(k);
    }
  }

  _scanSingleFile(filePath) {
    let st;
    try {
      st = statSync(filePath);
    } catch {
      return;
    }
    const size = Number(st.size || 0);
    const ino = Number(st.ino || 0);
    if (size <= 0) {
      this._clearPendingForFile(filePath);
      this.cursors.set(filePath, {
        offset: 0,
        remainder: '',
        ino,
        decoder: new StringDecoder('utf8'),
      });
      return;
    }

    let cur = this.cursors.get(filePath);
    let dropFirstPartialLine = false;
    if (!cur) {
      const startOffset = size > MAX_INITIAL_TAIL_BYTES ? size - MAX_INITIAL_TAIL_BYTES : 0;
      dropFirstPartialLine = startOffset > 0;
      cur = { offset: startOffset, remainder: '', ino, decoder: new StringDecoder('utf8') };
    } else if (size < cur.offset || (ino > 0 && cur.ino > 0 && ino !== cur.ino)) {
      // 日志发生截断或轮转替换，自动归零重扫并重置多字节 UTF-8 解码器
      this._clearPendingForFile(filePath);
      cur = { offset: 0, remainder: '', ino, decoder: new StringDecoder('utf8') };
    } else if (!cur.decoder) {
      cur.decoder = new StringDecoder('utf8');
    }

    if (size === cur.offset) {
      this.cursors.set(filePath, cur);
      return;
    }

    const bytesToRead = Math.min(size - cur.offset, MAX_READ_BYTES_PER_TICK);
    const buf = Buffer.allocUnsafe(bytesToRead);
    let fd = null;
    let bytesRead = 0;
    try {
      fd = openSync(filePath, 'r');
      bytesRead = readSync(fd, buf, 0, bytesToRead, cur.offset);
    } catch {
      return;
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {}
      }
    }

    if (bytesRead <= 0) return;
    // 使用 StringDecoder 流式缓冲跨越切片边界的 UTF-8 多字节序列（如中文），杜绝 U+FFFD 乱码
    const decoded = cur.decoder.write(buf.subarray(0, bytesRead));
    const chunkText = cur.remainder + decoded;
    const lines = chunkText.split(/\r?\n/);
    const nextRemainder = lines.pop() ?? '';
    if (dropFirstPartialLine && lines.length > 0) {
      lines.shift();
    }

    const refNow = this.refNowFn();
    for (const line of lines) {
      if (!line || (!line.includes('Monitor') && !line.includes('sir_flash_lite'))) continue;
      this._parseLine(filePath, line, refNow);
    }

    this.cursors.set(filePath, {
      offset: cur.offset + bytesRead,
      remainder: nextRemainder,
      ino,
      decoder: cur.decoder,
    });
  }

  _parseLine(filePath, line, refNow) {
    const g = GLOG_HEADER_RE.exec(line);
    if (!g) return;
    const [, , mm, dd, hh, mi, ss, frac, tid, , msg] = g;
    const tsMs = parseGlogTimestampMs(mm, dd, hh, mi, ss, frac, refNow);
    const tidKey = `${filePath}::${tid}`;

    const callMatch = CALLING_LLM_RE.exec(msg);
    if (callMatch) {
      this.pendingThreadModels.set(tidKey, {
        monitor: callMatch[1].trim(),
        model: callMatch[2].trim(),
        tsMs,
      });
      return;
    }

    const fallbackMatch = PARENT_FALLBACK_RE.exec(msg);
    if (fallbackMatch) {
      this._pushEvent({
        tsMs,
        monitor: fallbackMatch[1].trim(),
        model: '',
        kind: 'fallback_escalation',
        isHeavy: isHeavySafetyMonitor(fallbackMatch[1], ''),
        triggered: false,
        severity: 0,
        confidence: 0,
        reason: 'parent sir_flash_lite failed, escalated',
      });
      return;
    }

    const evalMatch = EVAL_COMPLETE_RE.exec(msg);
    if (evalMatch) {
      const monitor = evalMatch[1].trim();
      const pending = this.pendingThreadModels.get(tidKey);
      const model = pending && pending.monitor === monitor ? pending.model : '';
      this.pendingThreadModels.delete(tidKey);
      const triggered = evalMatch[2].toLowerCase() === 'true';
      const severity = evalMatch[3] ? Number(evalMatch[3]) : 0;
      const confidence = evalMatch[4] ? Number(evalMatch[4]) : 0;
      this._pushEvent({
        tsMs,
        monitor,
        model,
        kind: 'llm_eval',
        isHeavy: isHeavySafetyMonitor(monitor, model),
        triggered,
        severity,
        confidence,
        reason: triggered ? `Severity ${severity} / Confidence ${confidence}` : '',
      });
      return;
    }

    const finMatch = RUNNER_FINISHED_RE.exec(msg);
    if (finMatch) {
      const monitor = finMatch[1].trim();
      const triggered = finMatch[2].toLowerCase() === 'true';
      const rawReason = finMatch[3] ? finMatch[3].replace(/\\"/g, '"').trim() : '';
      // 跳过已由 LLM Monitor Evaluation complete 记录过的非触发重复汇总行，但保留所有带 reason 的触发项
      if (!triggered && monitor !== 'agy_tool_safety') return;
      this._pushEvent({
        tsMs,
        monitor,
        model: '',
        kind: 'runner_finished',
        isHeavy: isHeavySafetyMonitor(monitor, ''),
        triggered,
        severity: 0,
        confidence: 0,
        reason: rawReason.slice(0, 180),
      });
    }
  }

  _pushEvent(ev) {
    this.events.push({ id: ++this.seq, ...ev });
    if (this.events.length > MAX_STORED_EVENTS) {
      this.events.splice(0, this.events.length - MAX_STORED_EVENTS);
    }
  }

  /**
   * 严格按当前步骤执行时间窗 [stepStartMs - 1000, stepEndMs + 3000] 门控归属，
   * 防止后台子代理或另一聊天窗口触发的日志误触发当前会话的自动对冲。
   */
  queryForStepWindow(stepStartMs, stepEndMs, refNowMs = this.refNowFn()) {
    const hasValidWindow = Number(stepStartMs) > 0;
    const winStart = hasValidWindow ? Number(stepStartMs) - 1000 : 0;
    const winEnd = hasValidWindow
      ? Math.max(Number(stepEndMs) || Number(stepStartMs), Number(stepStartMs)) + 3000
      : 0;

    const matchedInTurn = [];
    const triggeredInTurn = [];
    const recentBackgroundTriggered = [];

    for (const ev of this.events) {
      if (Math.abs(refNowMs - ev.tsMs) > MAX_TRUSTED_AGE_MS) continue;
      const inTurn = hasValidWindow && ev.tsMs >= winStart && ev.tsMs <= winEnd;
      if (inTurn) {
        matchedInTurn.push(ev);
        if (ev.triggered) triggeredInTurn.push(ev);
      } else if (ev.triggered && refNowMs - ev.tsMs <= 5 * 60 * 1000) {
        recentBackgroundTriggered.push(ev);
      }
    }

    return {
      matchedInTurn,
      triggeredInTurn,
      recentBackgroundTriggered: recentBackgroundTriggered.slice(-3),
    };
  }
}
