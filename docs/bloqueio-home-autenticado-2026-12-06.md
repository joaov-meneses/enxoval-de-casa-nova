# Bloqueio da página inicial (`/`) para usuários autenticados

**Data:** 6 de dezembro de 2026
**Branch:** `homologacao`
**Estado:** Implementado e validado localmente.

---

## O que mudou

Enquanto a sessão estiver ativa, o usuário não acessa nem retorna para a página inicial pública (`/`). A liberação de `/` ocorre apenas quando a sessão expira (inatividade de 48h, validade absoluta de 7 dias, bloqueio/revogação) ou após o logout explícito.

### Servidor (`GET /`)
- [server/routes.ts](../server/routes.ts):
  - `authenticatedHomePath(req)`: quando existe cookie `enxoval_session`, valida a sessão no PostgreSQL com os mesmos critérios de `getCurrentUser` (incluindo atividade, expiração absoluta, conta ativa, banimentos e troca obrigatória de senha) e devolve `/change-password`, `/comecar` ou `/app`. Sem cookie, não consulta o banco.
  - `registerAuthenticatedHomeRedirect(app)`: intercepta `GET /` antes de arquivos estáticos e do Vite dev server, aplica `Cache-Control: no-store` e `Vary: Cookie` (impedindo restauração em *cache* HTTP ou *bfcache* do navegador) e responde `302` para o destino autenticado quando houver sessão válida.
- [server/index.ts](../server/index.ts): registra `registerAuthenticatedHomeRedirect(app)` antes de `registerSeoRoutes(app)` e dos *middlewares* estáticos / Vite.

### Frontend e navegação autenticada
- [src/enxovais.ts](../src/enxovais.ts): adiciona `casamia.signedIn` (`readSignedInHint`, `storeSignedInHint`) em `localStorage` para evitar relance visual da landing durante verificações no cliente.
- [src/LandingRoute.tsx](../src/LandingRoute.tsx): checa `fetchBootstrap()` na montagem e em eventos `pageshow` com `event.persisted` (*bfcache* ao usar Voltar/Avançar), redirecionando imediatamente com `window.location.replace(authenticatedHomeTarget(data))` se autenticado; limpa `casamia.signedIn` e `casamia.activeEnxoval` ao receber `401`.
- [src/hooks/useWorkspace.tsx](../src/hooks/useWorkspace.tsx) e [src/App.tsx](../src/App.tsx): mantêm `casamia.signedIn` sincronizado no bootstrap, em `401`, no `SESSION_EXPIRED_EVENT` e no `handleLogout`; impedem renderizar `<LandingPage />` quando há sessão ou carregamento autenticado em `/`, interceptam `popstate` se `user` tentar voltar para `/` mantendo a URL ativa no app e redirecionam caso o caminho seja `/`. Os links da marca em [src/App.tsx](../src/App.tsx) passam a apontar para `/app` (redefinindo a visualização no workspace) em vez de `/`.
- [src/components/onboarding/OnboardingFlow.tsx](../src/components/onboarding/OnboardingFlow.tsx), [src/components/NoAccessPage.tsx](../src/components/NoAccessPage.tsx) e [src/components/SubscriptionAccess.tsx](../src/components/SubscriptionAccess.tsx): removem links `<a href="/">` de telas autenticadas (`OnboardingFlow`, `NoAccessPage` e `SubscriptionAccess`) e sincronizam `casamia.signedIn`.

### Testes
- [tests/session-db.mjs](../tests/session-db.mjs): valida `GET /` em PostgreSQL real para visitante (`200` com `no-store`), usuário pendente de onboarding (`302 /comecar`), onboarding concluído (`302 /app`), troca de senha (`302 /change-password`), expiração de 48h/7 dias (`200`) e logout (`200`).
- [tests/root-access.spec.ts](../tests/root-access.spec.ts): suíte Playwright simulada cobrindo redirecionamento de `/`, `/comecar`, `/change-password`, clique na marca dentro de `/app` em 375/1366 px e liberação de `/` após expiração (`401`).
- [tests/session-ui.mjs](../tests/session-ui.mjs): atualizado para abrir `/app` ao validar throttling de atividade e expiração de sessão autenticada.

---

## Como validar e resultados observados

- `npm run lint` (`tsc --noEmit`): **passou** (`exit 0`).
- `POSTHOG_UPLOAD_SOURCEMAPS=false npm run build`: **passou** (`exit 0`).
- `npm run test:session-db`: **passou** (cobrindo `GET /` para visitante, usuário pendente em `/comecar`, usuário em `/app`, troca de senha em `/change-password`, expiração de 48h/7 dias e logout).
- `npm run test:google-auth-db` (`12/12` cenários) e `npm run test:app-routes` (`4/4`): **passaram** em série após as alterações.
- `npx playwright test tests/root-access.spec.ts tests/auth.spec.ts tests/google-auth-ui.spec.ts` (`PLAYWRIGHT_BASE_URL=http://127.0.0.1:4179` sobre `vite preview`): **84/84 passaram** (9/9 em `root-access.spec.ts` nas larguras `320`, `375`, `425` e `1366` px, redirecionamentos e liberação pós-expiração).
- `SESSION_UI_URL=http://127.0.0.1:4179 node tests/session-ui.mjs`: **passou** (`PASS: real interaction refreshes activity, idle time does not, expired session clears signed-in UI.`).
- `npx playwright test tests/product.spec.ts` (executado em conjunto na rodada anterior): os testes de encaixe em `320`–`1440` px, login com `/app` e WCAG em `1440` px passaram; 2 casos pré-existentes falharam sem relação com esta entrega (`Já posso assinar um plano?` no FAQ removido anteriormente da landing e contraste de opacidade em animação `.cm-how-step` em `390` px).
- Nota de desenvolvimento: instâncias já abertas de `npm run dev:portless` precisam ser reiniciadas para carregar o `registerAuthenticatedHomeRedirect(app)` no servidor.
