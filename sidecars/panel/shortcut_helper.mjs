/**
 * Windows 快捷方式 CDP 调试端口检测与修改异步队列助手 (shortcut_helper.mjs)。
 * 拆分自 main.mjs 以严守单文件 < 20 KB 门禁。
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { PLUGIN_ROOT } from '../../scripts/core_state.mjs';

const execFileAsync = promisify(execFile);
let shortcutInFlight = null;

export async function runShortcutHelper(mode = 'status') {
  if (process.platform !== 'win32') {
    return { supported: false, message: '快捷方式脚本仅适用于 Windows 平台' };
  }
  while (shortcutInFlight) {
    if (mode === 'status' && shortcutInFlight.mode === 'status') {
      return shortcutInFlight.promise;
    }
    try {
      await shortcutInFlight.promise;
    } catch {}
  }
  const promise = (async () => {
    const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'enable_cdp_shortcut.ps1');
    const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Json'];
    if (mode === 'status') psArgs.push('-StatusOnly');
    if (mode === 'undo') psArgs.push('-Undo');
    const { stdout } = await execFileAsync('powershell.exe', psArgs, {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    const lines = String(stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const jsonLine = [...lines].reverse().find((l) => l.startsWith('{') && l.endsWith('}'));
    if (!jsonLine) {
      throw new Error('快捷方式脚本未返回有效 JSON 结果');
    }
    return {
      supported: true,
      ...JSON.parse(jsonLine),
    };
  })();
  const entry = { mode, promise };
  shortcutInFlight = entry;
  try {
    return await promise;
  } finally {
    if (shortcutInFlight === entry) {
      shortcutInFlight = null;
    }
  }
}
