/**
 * Validação local completa para rodar antes do merge na `main`.
 *
 * Modos:
 *   npm run verify:main                -> lint, build, testes unitários, testes *-db/Redis e toda a E2E no navegador
 *   npm run verify:main -- --skip-db   -> tudo acima, pulando testes *-db/Redis (quando Docker/Postgres não está ativo)
 *   npm run verify:main -- --e2e-only  -> apenas build + suíte E2E Playwright (23 specs em vite preview + offline spec)
 *   npm run verify:main -- --smoke     -> troca os 24 specs E2E por um smoke set rápido dos fluxos principais
 *   npm run verify:main -- --workers=4 -> ajusta workers paralelos do Playwright (padrão: 2)
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { webkit } from '@playwright/test';

const args = process.argv.slice(2);
const e2eOnly = args.includes('--e2e-only');
const skipDb = args.includes('--skip-db');
const smokeOnly = args.includes('--smoke');
const workersArg = args.find(arg => arg.startsWith('--workers='));
const workers = workersArg ? Math.max(1, Number(workersArg.split('=')[1]) || 2) : 2;

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function quoteWinArg(arg) {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function runSync(bin, binArgs, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  const result =
    process.platform === 'win32' && bin.endsWith('.cmd')
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', [bin, ...binArgs].map(quoteWinArg).join(' ')], {
          stdio: 'inherit',
          env,
        })
      : spawnSync(bin, binArgs, { stdio: 'inherit', env });

  if (result.status !== 0) {
    throw new Error(`Comando falhou (${result.status ?? 'signal'}): ${bin} ${binArgs.join(' ')}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Não foi possível obter porta livre.')));
        return;
      }
      const { port } = addr;
      server.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHttp(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
    } catch {
      /* Aguardando servidor subir. */
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timeout aguardando servidor em ${url}`);
}

function startBackground(bin, binArgs, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (process.platform === 'win32' && bin.endsWith('.cmd')) {
    return spawn('cmd.exe', ['/d', '/s', '/c', [bin, ...binArgs].map(quoteWinArg).join(' ')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
  }
  return spawn(bin, binArgs, { stdio: ['ignore', 'pipe', 'pipe'], env });
}

function stopBackground(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  child.kill('SIGTERM');
}

function canConnectTcp(host, port, timeoutMs = 1500) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const done = ok => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function hasCommand(command) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  return spawnSync(probe, [command], { stdio: 'ignore', windowsHide: true }).status === 0;
}

function printHeader(title) {
  console.log(`\n=== ${title} ===`);
}

async function startPostmanSimulation(simPath, routePrefix = '/app') {
  const port = await getFreePort();
  const proc = startBackground('postman', [
    'simulation',
    'run',
    simPath,
    '--port',
    String(port),
    '--no-history',
  ]);
  const url = `http://127.0.0.1:${port}${routePrefix}`;
  try {
    await waitForHttp(`${url}/api/bootstrap`, 30_000);
    return { url, proc };
  } catch (err) {
    stopBackground(proc);
    throw err;
  }
}

async function runE2E() {
  printHeader('Playwright E2E (build de produção)');
  const viteBinRel = path.join('node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
  const viteBin = fs.existsSync(path.resolve(viteBinRel)) ? viteBinRel : npxBin;
  const previewPort = await getFreePort();
  const previewArgs =
    viteBin === npxBin
      ? ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort']
      : ['preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'];

  const previewUrl = `http://127.0.0.1:${previewPort}`;
  const playwrightBinRel = path.join(
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'playwright.cmd' : 'playwright',
  );
  const playwrightBin = fs.existsSync(path.resolve(playwrightBinRel)) ? playwrightBinRel : npxBin;
  const playwrightPrefix = playwrightBin === npxBin ? ['playwright'] : [];

  const hasPostman = hasCommand('postman');
  const postmanProcs = [];
  const e2eEnv = { PLAYWRIGHT_BASE_URL: previewUrl };

  const previewProc = startBackground(viteBin, previewArgs);
  try {
    await waitForHttp(previewUrl);
    if (hasPostman && !smokeOnly) {
      const appRoutesSim = await startPostmanSimulation('postman/simulations/app-routes.sim.yaml');
      postmanProcs.push(appRoutesSim.proc);
      e2eEnv.APP_ROUTES_SIMULATION_URL = appRoutesSim.url;

      const subSim = await startPostmanSimulation('postman/simulations/subscription-access.sim.yaml');
      postmanProcs.push(subSim.proc);
      e2eEnv.SUBSCRIPTION_SIMULATION_URL = subSim.url;
    } else if (!hasPostman && !smokeOnly) {
      console.log('[aviso] Postman CLI não encontrado; specs baseados em simulação Postman serão omitidos.');
    }

    const excludedSpecs = new Set(['documents-offline.spec.ts']);
    if (!hasPostman) {
      excludedSpecs.add('app-routes.spec.ts');
      excludedSpecs.add('subscription-access.spec.ts');
    }

    const allPreviewSpecs = fs
      .readdirSync('tests')
      .filter(name => name.endsWith('.spec.ts') && !excludedSpecs.has(name))
      .sort()
      .map(name => `tests/${name}`);

    const smokeSpecs = [
      'tests/auth.spec.ts',
      'tests/legal-pages.spec.ts',
      'tests/consent-banner.spec.ts',
    ];

    const playwrightArgs = [
      ...playwrightPrefix,
      'test',
      ...(smokeOnly ? smokeSpecs : allPreviewSpecs),
      `--workers=${workers}`,
    ];

    runSync(playwrightBin, playwrightArgs, e2eEnv);
  } finally {
    stopBackground(previewProc);
    for (const proc of postmanProcs) stopBackground(proc);
  }

  printHeader('Playwright E2E offline (Service Worker)');
  const offlinePort = await getFreePort();
  const offlineUrl = `http://127.0.0.1:${offlinePort}`;
  const offlineProc = startBackground(process.execPath, ['tests/support/store-offline-server.mjs'], {
    STORE_TEST_PORT: String(offlinePort),
  });
  try {
    await waitForHttp(`${offlineUrl}/api/bootstrap`);
    const offlineArgs = [...playwrightPrefix, 'test', 'tests/documents-offline.spec.ts'];
    if (smokeOnly && !fs.existsSync(webkit.executablePath())) {
      console.log(
        '[aviso] WebKit do Playwright não instalado; ignorando caso "iPhone WebKit" no modo --smoke (instale com: npx playwright install webkit).',
      );
      offlineArgs.push('--grep-invert=iPhone');
    }
    runSync(playwrightBin, offlineArgs, {
      PLAYWRIGHT_BASE_URL: offlineUrl,
      STORE_TEST_URL: offlineUrl,
    });
  } finally {
    stopBackground(offlineProc);
  }
}

async function runDbSuite() {
  printHeader('Testes com PostgreSQL e Redis');
  const dbPort = Number(process.env.POSTGRES_PORT ?? 5433);
  const redisPort = Number(process.env.REDIS_PORT ?? 6380);
  let startedDb = false;
  let startedRedis = false;

  if (!(await canConnectTcp('127.0.0.1', dbPort))) {
    console.log(`PostgreSQL não detectado em 127.0.0.1:${dbPort}; tentando npm run db:up...`);
    runSync(npmBin, ['run', 'db:up']);
    startedDb = true;
  }

  try {
    const dbScripts = [
      'test:billing-db',
      'test:feedback-db',
      'test:admin-api',
      'test:onboarding-db',
      'test:item-status-db',
      'test:password-reset-db',
      'test:google-auth-db',
      'test:invitations-db',
      'test:price-tracking-db',
      'test:ai-db',
      'test:freemium-db',
      'test:trust-db',
      'test:catalog-db',
      'test:planning-db',
      'test:housewarming-db',
      'test:enxoval-value-db',
      'test:fiscal-billing-db',
      'documents:check',
    ];
    for (const script of dbScripts) {
      runSync(npmBin, ['run', script]);
    }
    runSync('node', ['--import', 'tsx', 'tests/billing-risk-db.mjs']);
    runSync('node', ['--import', 'tsx', 'tests/billing-operations-db.mjs']);

    if (!(await canConnectTcp('127.0.0.1', redisPort))) {
      console.log(`Redis não detectado em 127.0.0.1:${redisPort}; tentando npm run redis:up...`);
      runSync(npmBin, ['run', 'redis:up']);
      startedRedis = true;
    }
    runSync(npmBin, ['run', 'test:shared-cache'], {
      REDIS_URL: process.env.REDIS_URL || `redis://127.0.0.1:${redisPort}`,
    });
  } finally {
    if (startedDb || startedRedis) {
      try {
        runSync(npmBin, ['run', 'db:down']);
      } catch {
        /* Não mascara o erro principal. */
      }
    }
  }
}

const buildEnv = {
  POSTHOG_UPLOAD_SOURCEMAPS: 'false',
  VITE_POSTHOG_KEY: '',
  VITE_GTM_ID: '',
};

const startedAt = Date.now();
try {
  if (!e2eOnly) {
    printHeader('Lint e Build');
    runSync(npmBin, ['run', 'lint']);
    runSync(npmBin, ['run', 'build'], buildEnv);

    printHeader('Testes unitários e de contrato');
    const unitScripts = [
      'test:fiscal-provider',
      'test:logging',
      'test:analytics',
      'test:product-scraper',
      'test:jev',
      'test:subscription-status',
      'test:catalog',
      'test:catalog-pricing',
      'test:lifecycle',
      'test:app-routes',
      'test:password-policy',
      'test:purchase-plan',
      'test:room-suggestions',
      'test:enxoval-value',
      'test:error-tracking',
    ];
    for (const script of unitScripts) {
      runSync(npmBin, ['run', script]);
    }

    if (!skipDb) {
      await runDbSuite();
    } else {
      console.log('\n[aviso] Testes *-db/Redis pulados por --skip-db.');
    }
  } else {
    printHeader('Build de produção para E2E');
    runSync(npmBin, ['run', 'build'], buildEnv);
  }

  await runE2E();

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nVerificação pré-main concluída com sucesso em ${elapsedSec}s.`);
} catch (err) {
  console.error('\nFalha na verificação pré-main:', err instanceof Error ? err.message : err);
  process.exit(1);
}
