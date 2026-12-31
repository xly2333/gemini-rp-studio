/**
 * 可选离线备选脚本：在无 --remote-debugging-port=0 时，通过 @electron/asar 为 app.asar 挂载
 * web-contents-created 自动注入与 CDP 同源的 @@ 隐身清洗脚本，并支持一键原子回滚 (--undo)。
 */

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadState } from './core_state.mjs';
import { collectActiveDelimiters } from './session_scope.mjs';
import { buildClientCleanerScript } from '../sidecars/panel/cdp_cleaner.mjs';

const PATCH_MARKER_START = '/* __RP_STUDIO_ASAR_PATCH_START__ */';
const PATCH_MARKER_END = '/* __RP_STUDIO_ASAR_PATCH_END__ */';

function resolveAsarPath() {
  if (process.env.ANTIGRAVITY_ASAR_PATH) {
    return path.resolve(process.env.ANTIGRAVITY_ASAR_PATH);
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  return path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app.asar');
}

function runAsarCli(args) {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  try {
    execFileSync(npxCmd, ['--no-install', '@electron/asar', ...args], { stdio: 'inherit' });
  } catch {
    execFileSync(npxCmd, ['-y', '@electron/asar', ...args], { stdio: 'inherit' });
  }
}

function main() {
  const mode = process.argv[2] || '--status';
  const asarPath = resolveAsarPath();
  const bakPath = `${asarPath}.rp-studio.bak`;

  if (!existsSync(asarPath)) {
    console.error(`[RP Studio] 未找到 app.asar: ${asarPath}`);
    process.exit(1);
  }

  if (mode === '--status') {
    console.log(`[RP Studio] app.asar: ${asarPath}`);
    console.log(`[RP Studio] 备份是否存在: ${existsSync(bakPath)}`);
    return;
  }

  if (mode === '--undo') {
    if (!existsSync(bakPath)) {
      console.error(`[RP Studio] 未找到备份文件: ${bakPath}`);
      process.exit(1);
    }
    const bakBuf = readFileSync(bakPath);
    if (bakBuf.length < 1024) {
      console.error(`[RP Studio] 备份文件异常过小，已中止恢复: ${bakPath}`);
      process.exit(1);
    }
    const tmpRestore = `${asarPath}.${process.pid}.restore.tmp`;
    copyFileSync(bakPath, tmpRestore);
    renameSync(tmpRestore, asarPath);
    console.log('[RP Studio] 已从备份原子恢复原始 app.asar（需先关闭 Antigravity 再执行）。');
    return;
  }

  if (mode === '--apply') {
    const state = loadState();
    const clientJs = buildClientCleanerScript(
      state.delimiter,
      state.cdpCleanerEnabled,
      collectActiveDelimiters()
    );
    const hookSnippet = [
      '',
      PATCH_MARKER_START,
      'try {',
      '  const _electron = require("electron");',
      '  if (_electron && _electron.app) {',
      '    _electron.app.on("web-contents-created", (_ev, contents) => {',
      '      contents.on("dom-ready", () => {',
      '        const url = String(contents.getURL() || "");',
      '        if (!url || url === "about:blank" || url.startsWith("data:") || url.startsWith("plugin://") || url.startsWith("devtools://") || url.startsWith("chrome-devtools://")) return;',
      `        contents.executeJavaScript(${JSON.stringify(clientJs)}).catch(() => {});`,
      '      });',
      '    });',
      '  }',
      '} catch (_e) {}',
      PATCH_MARKER_END,
      '',
    ].join('\n');

    if (!existsSync(bakPath)) {
      copyFileSync(asarPath, bakPath);
      console.log(`[RP Studio] 已创建原始备份: ${bakPath}`);
    }

    const workDir = mkdtempSync(path.join(tmpdir(), 'rp-studio-asar-'));
    const stagedAsar = `${asarPath}.${process.pid}.staged.tmp`;
    try {
      runAsarCli(['extract', asarPath, workDir]);
      const mainJsPath = path.join(workDir, 'dist', 'main.js');
      if (!existsSync(mainJsPath)) {
        throw new Error('解包后未找到入口文件 dist/main.js');
      }
      let src = readFileSync(mainJsPath, 'utf8');
      const startIdx = src.indexOf(PATCH_MARKER_START);
      const endIdx = src.indexOf(PATCH_MARKER_END);
      if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
        src = src.slice(0, startIdx) + src.slice(endIdx + PATCH_MARKER_END.length);
      }
      writeFileSync(mainJsPath, `${src.trimEnd()}\n${hookSnippet}`, 'utf8');
      runAsarCli(['pack', workDir, stagedAsar]);
      renameSync(stagedAsar, asarPath);
      console.log('[RP Studio] app.asar 离线补丁原子写入完成。重启 Antigravity 生效。');
    } finally {
      rmSync(stagedAsar, { force: true });
      rmSync(workDir, { recursive: true, force: true });
    }
    return;
  }

  console.error('用法: node ./scripts/patch_asar_fallback.mjs <--status|--apply|--undo>');
  process.exit(1);
}

main();
