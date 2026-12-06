# Desenvolvimento local com portless (2026-12-05)

## Problema

Ao rodar o servidor de desenvolvimento em múltiplas worktrees ou instâncias ao mesmo tempo (`npm run dev`), ocorriam dois conflitos:

1. A porta HTTP padrão (`3000`) só aceita um processo por vez.
2. Em `server/index.ts`, o Vite rodava em `middlewareMode: true` com `hmr: true` sem `{ server: httpServer }`, o que fazia cada instância abrir o WebSocket de HMR na porta padrão `24678`.

Em produção (Railway) e no CI (Node 22), o app continua rodando com `npm run build` / `npm run start` e `PORT` injetada pela plataforma, sem qualquer dependência do `portless`.

## O que mudou

- `portless.json`: define `"name": "casamia"` e `"script": "dev"` para gerar `casamia.localhost` no checkout principal e `<branch>.casamia.localhost` em worktrees vinculadas.
- `scripts/dev-portless.mjs` e scripts `dev:portless` / `dev:full:portless` em `package.json`: iniciam `tsx server/index.ts` via `portless` global (ou `npx --yes portless` como fallback, sem alterar `devDependencies`/`package-lock.json` para não afetar o CI em Node 22 nem o Railway). Em worktrees em *detached HEAD*, gera `PORTLESS_PREFIX` pelo nome da pasta da worktree para evitar colisão em `casamia.localhost`. No Windows sem `openssl` no `PATH` e sem proxy ativo, usa `PORTLESS_HTTPS=0` por padrão (HTTP na porta 80).
- `server/index.ts`: cria `httpServer = createServer(app)` antes do Vite, passa `hmr: { server: httpServer }` (eliminando o conflito na porta `24678`), libera `.localhost` em `allowedHosts`, vincula a `HOST` (`127.0.0.1` quando `PORTLESS_URL` está ativo, mantendo `0.0.0.0` fora do `portless`) e registra `PORTLESS_URL` no log de inicialização.
- `server/mailer.ts`: em desenvolvimento (`!isProductionServer()`), sem `APP_URL`, `appBaseUrl()` usa `PORTLESS_URL` antes de cair em `http://localhost:PORT`.
- `playwright.config.ts`: usa `PORTLESS_URL` como fallback de `PLAYWRIGHT_BASE_URL` e desativa o `webServer` automático quando uma URL externa já está definida.
- `README.md` e skills `trabalhar-em-worktree` (`.agents/skills/` e `.claude/skills/`): documentam o uso de `npm run dev:portless`.

## Como validar

1. `npm run lint` e `npm run build`.
2. Subir duas instâncias locais simultâneas via `portless` (por exemplo, o checkout principal e uma worktree ou segundo nome via `--name`) com `npm run db:up` ativo e verificar que ambas respondem via proxy `.localhost` sem conflito de porta HTTP nem de WebSocket HMR.

## Estado

Configurado e validado localmente em 2026-12-05.

---

## CI apenas na `main` e validação local pré-merge (2026-12-05)

- `.github/workflows/ci.yml`: gatilho reduzido para `push` em `branches: [main]`, removendo `develop`, `homologacao` e `pull_request` para executar a CI uma única vez por merge na `main`.
- `scripts/verify-before-main.mjs` e scripts `verify:main` / `test:e2e:local` em `package.json`: executam localmente `lint`, `build`, testes unitários, suíte `*-db`/Redis e testes Playwright E2E contra o build de produção (`vite preview` + simulações Postman quando disponíveis + `tests/documents-offline.spec.ts`). Aceita `--skip-db`, `--e2e-only`, `--smoke` e `--workers=<n>`.

