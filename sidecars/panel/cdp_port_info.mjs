/**
 * Antigravity DevToolsActivePort 读取助手模块。
 * 拆分自 cdp_cleaner.mjs 以严守单文件 < 20 KB 门禁。
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export function getDevToolsPortFileCandidates(env = process.env) {
  if (env.ANTIGRAVITY_DEVTOOLS_PORT_FILE) {
    return [path.resolve(env.ANTIGRAVITY_DEVTOOLS_PORT_FILE)];
  }
  const home = homedir();
  if (process.platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return [
      path.join(appData, 'Antigravity', 'DevToolsActivePort'),
      path.join(appData, 'Antigravity IDE', 'DevToolsActivePort'),
    ];
  }
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    ];
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    path.join(xdg, 'Antigravity', 'DevToolsActivePort'),
    path.join(xdg, 'antigravity', 'DevToolsActivePort'),
  ];
}

export function readActivePortInfo(env = process.env) {
  for (const filePath of getDevToolsPortFileCandidates(env)) {
    try {
      if (!existsSync(filePath)) continue;
      const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
      const port = Number((lines[0] || '').trim());
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        return {
          found: true,
          port,
          wsPath: (lines[1] || '').trim(),
          portFile: filePath,
        };
      }
    } catch {
      // 继续尝试下一个候选文件
    }
  }
  return {
    found: false,
    port: null,
    wsPath: '',
    portFile: getDevToolsPortFileCandidates(env)[0] || '',
  };
}
