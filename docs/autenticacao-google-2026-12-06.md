# Autenticação com Google (OAuth 2.0 + OIDC com PKCE)

**Data:** 6 de dezembro de 2026
**Branch:** `homologacao`
**Estado:** Implementado e validado localmente (pendente configurar `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` nos ambientes Railway de homologação e produção).

---

## O que mudou

### Banco e contrato compartilhado
- [server/migrations.ts](../server/migrations.ts): tornou `users.password_hash` anulável para contas criadas apenas com Google e criou as tabelas `user_identities` (`provider = 'google'`, `provider_user_id` único por provedor, índice por usuário) e `oauth_states` (`state_hash`, `browser_nonce_hash`, `code_verifier`, `nonce`, `mode`, `return_to`, `invitation_token_hash`, `signup_payload`, `dev_callback_origin`, `expires_at`) para suporte seguro a múltiplas réplicas sem sessão em memória.
- [shared/googleAuth.ts](../shared/googleAuth.ts): centralizou códigos fixos de erro (`GOOGLE_AUTH_ERROR_MESSAGES`), avisos (`GOOGLE_AUTH_NOTICE_MESSAGES`) e eventos de retorno (`GoogleAuthReturnEvent`).

### Backend e segurança
- [server/googleAuth.ts](../server/googleAuth.ts):
  - `GET /api/auth/providers`: expõe `{ google: boolean }` verificando dinamicamente `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.
  - `POST /api/auth/google/start`: suporta `login`, `register`, `link` (exige sessão autenticada e ausência de Google já conectado) e `invite` (exige token válido em `enxoval_invitations`, usando `login_hint` do convite); grava `oauth_states` no PostgreSQL com expiração de 10 minutos, envia desafio PKCE `S256` e grava cookie HttpOnly `casamia_oauth_state` (`browser_nonce`).
  - `GET /api/auth/google/callback`: exige correspondência em tempo constante entre `browser_nonce` e `browser_nonce_hash` (uso único com `DELETE ... RETURNING *`), respeita bloqueios da Fase 9 (`assertNotBlocked` por IP/aparelho/usuário e conta inativa), troca o código por `id_token` e valida assinatura RS256 via JWKS do Google com `node:crypto` (cache por `max-age` e *refresh* sob demanda por `kid`, `iss`, `aud`/`azp`, `exp` com tolerância de 60s, `iat`, `nonce` e `email_verified === true`).
  - **Auto-link seguro e proteção contra *pre-account takeover*:** ao encontrar usuário existente pelo mesmo e-mail com `email_verified_at IS NOT NULL`, vincula automaticamente a identidade Google e envia aviso de segurança (`googleLinkedEmail` em [server/mailer.ts](../server/mailer.ts)). Se a conta pré-existente tiver `email_verified_at IS NULL`, zera `password_hash`, remove sessões antigas, revoga tokens pendentes de redefinição e confirmação de e-mail, adota o nome vindo do Google e marca `email_verified_at = now()`.
  - Sanitiza `returnTo` com `sanitizeReturnTo` / `checkoutReturnPath` para bloquear *open redirects*.
- [server/security.ts](../server/security.ts) e [server/routes.ts](../server/routes.ts): `verifyPassword` aceita `string | null | undefined` retornando `false` sem erro para contas sem senha; `/auth/change-password` verifica presença de `password_hash`; `registerApiRoutes` aceita `endpoints` injetáveis para testes automatizados isolados.
- [server/logRedaction.ts](../server/logRedaction.ts): acrescenta `verifier` e `codeverifier` à redação de logs.
- [server/profile.ts](../server/profile.ts): `GET /api/profile` passa a retornar `hasPassword` e `google: { available, connected, email }`; `DELETE /api/profile/identities/google` remove o vínculo e bloqueia com HTTP `409` (`PASSWORD_REQUIRED_TO_UNLINK`) caso `password_hash IS NULL`.
- [server/admin.ts](../server/admin.ts): `/api/admin/users` expõe `hasPassword` e `authProviders`.

### Frontend, analytics e textos legais
- [src/components/GoogleIcon.tsx](../src/components/GoogleIcon.tsx), [src/components/AuthPage.tsx](../src/components/AuthPage.tsx) e [src/auth.css](../src/auth.css): exibem `"Continuar com Google"` e divisor `"ou"` acima do formulário em `/login` e `/cadastro` (apenas quando `/api/auth/providers` retorna `google: true`), aviso legal discreto abaixo do formulário no login, trava contra duplo clique (`googleSubmitting`) e exibição limpa de `?auth_error`. Ajustes compactos em `(min-width: 1024px) and (max-height: 820px)` e `(max-width: 1023px)` preservam o botão principal visível sem quebrar o layout atual quando o Google está desligado.
- [src/components/InvitationPage.tsx](../src/components/InvitationPage.tsx) e [src/product.css](../src/product.css): botão Google no fluxo de convite (`mode: 'invite'`) tanto para novos convidados quanto para contas existentes sem sessão, preservando o token em `sessionStorage` (`casamia:pending_invite_token`) caso retorne com `invite_email_mismatch`.
- [src/components/ProfileDialog.tsx](../src/components/profile.css) e [src/hooks/useWorkspace.tsx](../src/hooks/useWorkspace.tsx): seção **Conta Google** no perfil (conectar/desconectar), botão `"Criar senha por e-mail"` quando `!hasPassword`, impedimento visual de desconexão sem senha e *toast* de confirmação ao retornar com `?auth_notice=google_linked`.
- [src/analytics/events.ts](../src/analytics/events.ts), [src/analytics/authReturn.ts](../src/analytics/authReturn.ts) e [src/components/onboarding/OnboardingFlow.tsx](../src/components/onboarding/OnboardingFlow.tsx): identifica e captura retorno de `google_signup`, `google_login` e `google_invite` com `method: 'google'`.
- [src/components/AdminPage.tsx](../src/components/AdminPage.tsx): exibe selo `Google` ou `E-mail + Google` na listagem administrativa.
- [shared/legal.ts](../shared/legal.ts) e [src/components/PrivacyPage.tsx](../src/components/PrivacyPage.tsx): atualiza data da política para `6 de dezembro de 2026` e documenta a opção de login com Google.

---

## Google Cloud Console (configuração)

- **Projeto:** `Casa Mia` (`casa-mia-516917`).
- **Tela de consentimento:** externa e publicada (`Publicar aplicativo`), escopos mínimos (`openid`, `userinfo.email`, `userinfo.profile`), contato `contato@devspot.com.br` e links legais públicos (`/privacidade`, `/termos`).
- **Cliente OAuth Web (`Casa Mia Web`):**
  - Origens JS autorizadas: `http://localhost:3000`, `https://larume-staging.up.railway.app`, `https://enxoval-de-casa-nova-production.up.railway.app`.
  - URIs de redirecionamento autorizadas: `http://localhost:3000/api/auth/google/callback`, `https://larume-staging.up.railway.app/api/auth/google/callback`, `https://enxoval-de-casa-nova-production.up.railway.app/api/auth/google/callback`.
  - **Restrição conhecida (`.localhost`) e *relay* loopback em dev:** o Google Cloud Console recusa domínios `.localhost` (`casamia.localhost`) como URI autorizada, exigindo `http://localhost:3000/api/auth/google/callback`. Por isso, tanto `npm run dev` (direto na porta `3000`) quanto `npm run dev:portless` (`http://casamia.localhost` / `http://<branch>.casamia.localhost`) funcionam com login Google: em desenvolvimento, [server/index.ts](../server/index.ts) e [server/googleAuth.ts](../server/googleAuth.ts) sobem um *relay* loopback na porta configurada em `GOOGLE_REDIRECT_URI` (inativo em produção) que encaminha `/api/auth/google/callback` à origem local (`localhost` / `127.0.0.1` / `*.localhost`) registrada em `oauth_states.dev_callback_origin` sem consumir o `state` nem o cookie.
  - Nenhuma credencial (`GOOGLE_CLIENT_SECRET`) é versionada no repositório; no ambiente local fica apenas no `.env` ignorado pelo Git.

---

## Referências visuais (`DESIGN.md`) e filtro da marca

Consultadas via `npm run design:refs`: **`revolut`**, **`1win`** e **`circleci`** (em diretório temporário do sistema, sem salvar no repositório).

- **O que inspirou:**
  - Separação clara entre o gatilho de acesso rápido e o formulário tradicional por divisor curto (`circleci` / `revolut`), hierarquia direta sem excesso de ruído acima do formulário.
  - Botão secundário neutro com altura confortável (`48px`), contorno visível e contraste alto, evitando competir visualmente com o botão primário de ação em terracota.
- **O que foi descartado pelo filtro Casa Mia (`DESIGN.md`):**
  - Fundos escuros e cartões preto/cinza grafite (`1win`, `revolut` dark), cores neon ou de casas de apostas (`1win`), tipografias de terceiros e estilos corporativos frios (`circleci`). Tudo foi traduzido para o tema **Linho Terracota** (`--cm-*` em [src/index.css](../src/index.css), tipografia Fraunces + Nunito, foco interno de 2px em `--cm-primary-dark` e contraste >= 4,5:1).

---

## Como validar e resultados observados

Todas as validações abaixo foram executadas localmente após a edição final de código e testes:

1. **Lint e build:**
   - `npm run lint` (`tsc --noEmit`): **passou** (`exit 0`).
   - `npm run build` (Vite + esbuild + postbuild): **passou** (`exit 0`).
2. **Testes unitários e de integração em PostgreSQL local (em série, schemas descartáveis, `MAIL_DRIVER=memory`):**
   - `npm run test:google-auth-db`: **passou** (12/12 cenários: `/auth/providers`, cadastro Google, login recorrente por `sub` + `sanitizeReturnTo`, recusa de senha/change-password sem senha, auto-link verificado + alerta, proteção contra *pre-account takeover*, rejeições OIDC/CSRF/replay/cancelamento, bloqueios Fase 9 e conta inativa, vínculo/desvínculo/409 no perfil, convites, `/admin/users` e *relay* loopback em dev para `portless`/worktrees).
   - `npm run test:password-policy`: **passou** (4/4).
   - `npm run test:password-reset-db`: **passou**.
   - `npm run test:invitations-db`: **passou**.
   - `npm run test:profile-db`: **passou**.
   - `npm run test:trust-db`: **passou**.
   - `npm run test:growth-db`: **passou**.
   - `npm run test:admin-api`: **passou**.
   - `npm run test:session-db`: **passou**.
   - `npm run test:logging`: **passou** (6/6).
   - `npm run test:analytics`: **passou** (37/37).
   - `npm run test:app-routes`: **passou** (4/4).
3. **Playwright (build de produção em `vite preview`, 320 / 375 / 425 / 1366 px):**
   - `npx playwright test tests/auth.spec.ts tests/google-auth-ui.spec.ts tests/legal-pages.spec.ts` (`PLAYWRIGHT_BASE_URL=http://127.0.0.1:4179`): **80/80 passaram** (incluindo contraste, anel de foco *inset*, dobra, aviso de cookies móvel em build com `VITE_POSTHOG_KEY`, duplo clique, `/convite` e `ProfileDialog`).
   - `npm run verify:main -- --e2e-only --smoke`: **passou** (`61 passed, 22 skipped` nos testes condicionais sem chaves de analytics no build do script; `5/5 passed` em `tests/documents-offline.spec.ts`; caso *iPhone WebKit* ignorado pelo `--smoke` por WebKit não instalado).
   - Observação sobre `tests/profile-ui.mjs`: o script legado fora da CI falhou por *timeout* aguardando `ArrowDown` abrir o menu `'Ações do enxoval e da conta'` em `1920px` (comportamento pré-existente no *wrapper* de botão/menu; a abertura por clique e todas as ações do `ProfileDialog` com Google passaram nos testes Playwright de `tests/google-auth-ui.spec.ts` e no `test:profile-db`).
4. **Smoke tests ao vivo no servidor local (`tsx server/index.ts` com `.env` e PostgreSQL reais):**
   - `GET /api/auth/providers` devolveu `200` `{"google":true}`.
   - `POST /api/auth/google/start` (`mode: "login"`) devolveu `200` com URL válida de `https://accounts.google.com/o/oauth2/v2/auth`, `client_id` idêntico ao `.env`, `redirect_uri=http://localhost:3000/api/auth/google/callback`, `code_challenge_method=S256`, `scope=openid email profile` e cookie HttpOnly `casamia_oauth_state`.
   - **Relay `portless` -> `localhost:3000`:** com servidor em `PORT=4899` e `PORTLESS_URL=http://casamia.localhost`, `POST /api/auth/google/start` gravou `dev_callback_origin = 'http://casamia.localhost'`, e `GET http://localhost:3000/api/auth/google/callback?code=smoke&state=...` devolveu `302` para `http://casamia.localhost/api/auth/google/callback?code=smoke&state=...`.

> **Pendências externas / CI:** A esteira completa do GitHub Actions (`.github/workflows/ci.yml`) e o *login* interativo completo ponta-a-ponta contra os servidores reais do Google (em navegador com conta Google real após deploy com as variáveis no Railway) ainda dependem da configuração das credenciais no Railway e de *push*.
