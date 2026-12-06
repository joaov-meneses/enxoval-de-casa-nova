/**
 * Launcher local do Casa Mia via portless, para rodar múltiplas worktrees/instâncias sem conflito de porta.
 * Não é usado em produção (Railway) nem no CI.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function hasCommand(command) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  const result = spawnSync(probe, [command], { stdio: 'ignore', windowsHide: true });
  return result.status === 0;
}

function sanitizeLabel(raw) {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * Em worktrees em detached HEAD, o próprio portless omite o prefixo de worktree e colide no nome base.
 * Gera um prefixo estável pelo nome da pasta da worktree quando o usuário não informou --prefix/--no-worktree.
 */
function resolveDetachedWorktreePrefix(args) {
  if (process.env.PORTLESS_PREFIX !== undefined) return undefined;
  if (args.some(arg => arg === '--no-worktree' || arg === '--prefix' || arg.startsWith('--prefix='))) {
    return undefined;
  }
  try {
    const out = execFileSync(
      'git',
      ['rev-parse', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    ).trim();
    const [gitDir, gitCommonDir, branch] = out.split(/\r?\n/);
    if (!gitDir || !gitCommonDir || branch !== 'HEAD') return undefined;
    if (path.resolve(gitDir) === path.resolve(gitCommonDir)) return undefined;
    return sanitizeLabel(path.basename(process.cwd())) || undefined;
  } catch {
    return undefined;
  }
}

function isProxyRunning() {
  const stateDir = process.env.PORTLESS_STATE_DIR || path.join(os.homedir(), '.portless');
  const pidFile = path.join(stateDir, 'proxy.pid');
  try {
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const extraArgs = process.argv.slice(2);
const env = { ...process.env };

const detachedPrefix = resolveDetachedWorktreePrefix(extraArgs);
if (detachedPrefix) {
  env.PORTLESS_PREFIX = detachedPrefix;
}

// No Windows sem OpenSSL no PATH e sem proxy já ativo, usa HTTP local por padrão para evitar erro de CA.
const wantsHttpsFlag = extraArgs.includes('--https');
if (
  env.PORTLESS_HTTPS === undefined &&
  !wantsHttpsFlag &&
  process.platform === 'win32' &&
  !hasCommand('openssl') &&
  !isProxyRunning()
) {
  env.PORTLESS_HTTPS = '0';
}

function findGlobalPortlessEntry() {
  try {
    const globalRoot = execFileSync(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['root', '-g'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: process.platform === 'win32' },
    ).trim();
    const entry = path.join(globalRoot, 'portless', 'dist', 'cli.js');
    if (fs.existsSync(entry)) return entry;
  } catch {
    /* Segue para lookup no PATH / npx. */
  }
  return null;
}

const tsxRel = path.join('node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
const commandTarget = fs.existsSync(path.resolve(process.cwd(), tsxRel)) ? tsxRel : 'tsx';
const portlessArgs = ['run', ...extraArgs, commandTarget, 'server/index.ts'];

const globalPortlessEntry = findGlobalPortlessEntry();
let child;

if (globalPortlessEntry) {
  child = spawn(process.execPath, [globalPortlessEntry, ...portlessArgs], {
    stdio: 'inherit',
    env,
  });
} else {
  const runner = hasCommand('portless') ? 'portless' : 'npx';
  const rawArgs = runner === 'portless' ? portlessArgs : ['--yes', 'portless', ...portlessArgs];
  if (process.platform === 'win32') {
    const cmdLine = [runner, ...rawArgs]
      .map(arg => (/[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
      .join(' ');
    child = spawn('cmd.exe', ['/d', '/s', '/c', cmdLine], { stdio: 'inherit', env });
  } else {
    child = spawn(runner, rawArgs, { stdio: 'inherit', env });
  }
}

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on('error', err => {
  console.error('Falha ao iniciar o portless:', err instanceof Error ? err.message : err);
  process.exit(1);
});
