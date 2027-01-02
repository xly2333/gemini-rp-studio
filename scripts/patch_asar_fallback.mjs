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
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadState } from './core_state.mjs';
import { collectActiveDelimiters } from './session_scope.mjs';
import { buildClientCleanerScript } from '../sidecars/panel/cdp_cleaner.mjs';

const PATCH_MARKER_START = '/* __RP_STUDIO_ASAR_PATCH_START__ */';
const PATCH_MARKER_END = '/* __RP_STUDIO_ASAR_PATCH_END__ */';
const PINNED_ASAR_PKG = '@electron/asar@3.2.18';

function resolveAsarPath() {
  if (process.env.ANTIGRAVITY_ASAR_PATH) {
    return path.resolve(process.env.ANTIGRAVITY_ASAR_PATH);
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  return path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app.asar');
}

function findNpxCliScript() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    path.resolve(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return '';
}

function findLocalAsarBin() {
  const candidates = [
    path.join(process.cwd(), 'node_modules', '@electron', 'asar', 'bin', 'asar.js'),
    path.join(path.dirname(process.execPath), 'node_modules', '@electron', 'asar', 'bin', 'asar.js'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return '';
}

function runAsarCli(args) {
  const localBin = findLocalAsarBin();
  if (localBin) {
    execFileSync(process.execPath, [localBin, ...args], { stdio: 'inherit' });
    return;
  }

  const npxCli = findNpxCliScript();
  if (npxCli) {
    try {
      execFileSync(process.execPath, [npxCli, '--no-install', PINNED_ASAR_PKG, ...args], {
        stdio: 'inherit',
      });
      return;
    } catch {
      execFileSync(process.execPath, [npxCli, '-y', PINNED_ASAR_PKG, ...args], {
        stdio: 'inherit',
      });
      return;
    }
  }

  if (process.platform === 'win32') {
    throw new Error(
      `未找到本地 @electron/asar 或 npx-cli.js；请先安装 ${PINNED_ASAR_PKG}（npm i -g ${PINNED_ASAR_PKG}）`
    );
  }
  try {
    execFileSync('npx', ['--no-install', PINNED_ASAR_PKG, ...args], { stdio: 'inherit' });
  } catch {
    execFileSync('npx', ['-y', PINNED_ASAR_PKG, ...args], { stdio: 'inherit' });
  }
}

function atomicCopyFile(srcPath, dstPath) {
  const tmpPath = `${dstPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    copyFileSync(srcPath, tmpPath);
    renameSync(tmpPath, dstPath);
  } finally {
    rmSync(tmpPath, { force: true });
  }
}

export function buildUnpackArgs(asarPath) {
  const unpackedDir = `${asarPath}.unpacked`;
  if (!existsSync(unpackedDir)) return [];
  let st;
  try {
    st = statSync(unpackedDir);
  } catch {
    return [];
  }
  if (!st.isDirectory()) return [];
  let entries = [];
  try {
    entries = readdirSync(unpackedDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs = [];
  const files = [];
  for (const ent of entries) {
    if (!ent?.name) continue;
    if (ent.isDirectory()) dirs.push(ent.name);
    else if (ent.isFile()) files.push(ent.name);
  }
  const args = [];
  if (dirs.length === 1) {
    args.push('--unpack-dir', dirs[0]);
  } else if (dirs.length > 1) {
    args.push('--unpack-dir', `{${dirs.join(',')}}`);
  }
  if (files.length === 1) {
    args.push('--unpack', files[0]);
  } else if (files.length > 1) {
    args.push('--unpack', `{${files.join(',')}}`);
  }
  return args;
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
    atomicCopyFile(bakPath, asarPath);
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
      '        const url = String(contents.getURL() || "").toLowerCase();',
      '        if (!url || url === "about:blank" || url.startsWith("data:") || url.startsWith("plugin://") || url.startsWith("devtools://") || url.startsWith("chrome-devtools://")) return;',
      `        contents.executeJavaScript(${JSON.stringify(clientJs)}).catch(() => {});`,
      '      });',
      '    });',
      '  }',
      '} catch (_e) {}',
      PATCH_MARKER_END,
      '',
    ].join('\n');

    const workDir = mkdtempSync(path.join(tmpdir(), 'rp-studio-asar-'));
    const stagedAsar = `${asarPath}.${process.pid}.staged.tmp`;
    try {
      runAsarCli(['extract', asarPath, workDir]);
      const mainJsPath = path.join(workDir, 'dist', 'main.js');
      if (!existsSync(mainJsPath)) {
        throw new Error('解包后未找到入口文件 dist/main.js');
      }
      let src = readFileSync(mainJsPath, 'utf8');
      const alreadyPatched = src.includes(PATCH_MARKER_START);
      // 仅当当前 app.asar 为未打补丁的官方版本时原子刷新备份，防止宿主升级后旧备份毁坏新版
      if (!alreadyPatched) {
        atomicCopyFile(asarPath, bakPath);
        console.log(`[RP Studio] 已原子创建/刷新原始备份: ${bakPath}`);
      }
      const startIdx = src.indexOf(PATCH_MARKER_START);
      const endIdx = src.indexOf(PATCH_MARKER_END);
      if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
        src = src.slice(0, startIdx) + src.slice(endIdx + PATCH_MARKER_END.length);
      }
      writeFileSync(mainJsPath, `${src.trimEnd()}\n${hookSnippet}`, 'utf8');
      runAsarCli(['pack', workDir, stagedAsar, ...buildUnpackArgs(asarPath)]);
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

function normalizeEntryPath(filePath) {
  const resolved = path.resolve(filePath);
  let real = resolved;
  try {
    real = realpathSync(resolved);
  } catch {}
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try {
    const selfPath = fileURLToPath(import.meta.url);
    return normalizeEntryPath(process.argv[1]) === normalizeEntryPath(selfPath);
  } catch {
    const argvHref = pathToFileURL(path.resolve(process.argv[1])).href;
    return process.platform === 'win32'
      ? argvHref.toLowerCase() === import.meta.url.toLowerCase()
      : argvHref === import.meta.url;
  }
}

if (isDirectEntry()) {
  main();
}
