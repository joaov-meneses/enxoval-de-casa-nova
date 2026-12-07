# Modo gratuito limitado, funil PostHog e Cloudflare — 07/12/2026

## O que mudou

### 1. Modo gratuito limitado no `/app`
- **Backend (`server/freemium.ts`, `server/routes.ts`, `server/housewarming.ts`):**
  - Removido o bloqueio total `subscriptionRequired()` para `plan === 'free'` em `lockEnxovalLimits`, `lockUserLimits`, `requireEnxovalMember`, `fetchBootstrap` e no middleware global de `server/routes.ts`.
  - `POST /enxovais` agora cria o primeiro enxoval de contas gratuitas via `createEnxovalForUser`, aplicando `trimToLimits` com `FREE_PLAN_LIMITS` (**1 enxoval, 2 ambientes, 10 itens por ambiente**) e retornando `201`.
  - Mantido o bloqueio (`403 SUBSCRIPTION_REQUIRED`) para `plan === 'free'` em `POST /enxovais/:id/invitations` (convite de moradores) e nas rotas de escrita/publicação do Chá de Casa Nova (`PUT /enxovais/:id/housewarming`, `POST /enxovais/:id/housewarming/read`, `DELETE /enxovais/:id/housewarming/reservations/:reservationId`, além do filtro público em `publicList`).
- **Frontend (`src/components/SubscriptionAccess.tsx`, `src/components/PaywallDialog.tsx`, `src/components/ProfileDialog.tsx`):**
  - `SubscriptionAccess` não substitui mais o workspace por uma tela cheia de bloqueio quando o usuário está no plano `'free'`.
  - Limites (`LIMIT_REACHED_*`), eventos `casamia:subscription-required` e ações protegidas por `useSubscriptionCheck` (como `ExportMenu`) abrem o `PaywallDialog` sobre o app.

### 2. Medição completa do funil no PostHog
- `src/analytics/events.ts`: adicionado `plan_selected` (`plan`, `source`).
- `src/components/PlanSelection.tsx` e `src/components/PaywallDialog.tsx`: disparam `plan_selected` ao alternar entre `'pass'` e `'monthly'`.
- `src/api.ts`: `signup_submit` passa `{ method: 'email' }`.
- `server/googleConversions.ts`: `sendPurchaseConversion` (disparado em `checkout.session.completed` para o **Passe da Casa Nova**) passa a enviar `subscription_payment_succeeded` ao PostHog (com deduplicação `posthog:${session.id}` em `stripe_events`), igualando a cobertura que já existia para o plano **Mensal** via `invoice.paid`.

### 3. Domínio e proxy Cloudflare (`casamia.devspot.com.br`)
- Adicionado o domínio customizado `casamia.devspot.com.br` no ambiente `production` da Railway (porta `8080`).
- Configurados no Cloudflare (`devspot.com.br`) os registros `CNAME casamia -> 0xefrbsw.up.railway.app` (com Proxy ativado) e `TXT _railway-verify.casamia`, com SSL/TLS em modo `Full` e certificado validado.

## Como validar

Executado localmente na worktree `agente/freemium-e-funil` (commit `1189ebbdbdeda9d6ff0a73a1b92596daa1086694`):
- `npm run lint` — passou
- `npm run build` — passou
- `npm run test:analytics` — passou (37/37)
- `npm run test:subscription-status` — passou (4/4)
- `npm run test:freemium-db` — passou
- `npm run test:onboarding-db` — passou
- `npm run test:invitations-db` — passou
- `npm run test:billing-db` — passou
- `npm run test:housewarming-db` — falhou em asserção pré-existente na linha 86 (`publicCode` extra na resposta pública)
- `tests/subscription-access.spec.ts` (Playwright) — não executado localmente (depende do servidor de simulação na porta 4904); pendente no CI/execução E2E.

## Estado
- Implementado, revisado e testado na branch `agente/freemium-e-funil` (worktree `../enxoval-freemium`). Aguardando decisão de integração em `develop`.
- `https://casamia.devspot.com.br` ativo via Cloudflare (`HTTP 200`, SSL válido). **Lembrete:** atualizar `APP_URL` na Railway (`production`) para `https://casamia.devspot.com.br` quando for virar a chave para o domínio novo (e cadastrar a URL de callback OAuth/Stripe se necessário).
