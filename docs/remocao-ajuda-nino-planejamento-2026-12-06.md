# Remoção da "Ajuda do Nino" na aba de Planejamento — 2026-12-06

## O que mudou

O card **"Ajuda do Nino"** (`NinoAssistant`, seção `.pp-card.pp-nino`) foi removido da aba **Planejamento** (`/app/:enxovalId/plano`), junto de todo o código morto associado no cliente, servidor, estilos, testes e scripts de CI.

### Cliente (`src/`)

- `src/components/PurchasePlan.tsx` e `src/App.tsx`: remoção do componente `NinoAssistant`, das props `ninoCelebration`, `onUrgencyScores` e `onMoveItem` em `PurchasePlanView` e do texto de ajuda que mencionava o ranking do Nino no Planejamento.
- `src/hooks/useWorkspace.tsx`: remoção de `useNinoCelebration`, `ninoCelebration`, `celebrateWithNino` e `applyUrgencyScores`.
- Arquivos removidos: `src/components/NinoAssistant.tsx`, `src/components/NinoMood.tsx`, `src/components/ninoMood.css`, `src/nino.ts`, `src/hooks/useNinoCelebration.ts` e `src/hooks/useJevEnabled.ts`.
- `src/planning.css`: remoção das regras `.pp-nino*` (desktop e responsivo).
- `src/components/Nino.tsx` e `src/components/nino.css`: remoção das poses `celebrate` e `rest` e da animação `@keyframes nino-celebrate` (exclusivas da antiga Ajuda do Nino). As poses `wave`, `think`, `happy` e `keys` seguem ativas.
- `src/api.ts` e `src/types.ts`: remoção de `fetchAiStatus`, `recommendNextItem`, `prioritizeEnvironment`, `NextItemRecommendation` e `ItemUrgencyResult`.
- `src/planning/purchaseUrgency.ts`: remoção de `urgencyLabel` (mantidos `URGENCY_SCALE`, `URGENCY_LEVELS` e `URGENCY_RUBRIC_VERSION`).
- `src/analytics/apiEvents.ts`: remoção dos mapeamentos `/api/ai/recommend` e `/api/ai/prioritize` em `nino_used` (mantido `/api/ai/assess-item`).

### Servidor (`server/`)

- `server/ai.ts`: remoção das rotas `GET /api/ai/status`, `POST /api/ai/recommend` e `POST /api/ai/prioritize`, bem como de importações e limitador de requisições exclusivos delas.
- `server/services/jev.ts`: remoção de `candidatesFor`, `recommendNext`, `Candidate`, `NextRecommendation`, `MAX_CANDIDATES`, `MAX_OPTIONS`, `MIN_OPTION_PROBABILITY` e `JEV_THRESHOLDS.recommendation`.

### O que foi preservado

- Cadastro/avaliação de item novo via `POST /api/ai/assess-item` (`assessItemDraft` no `AddItemModal` e `assessItem` em `server/services/jev.ts`).
- Cálculo em lote e validação de urgência do catálogo (`precomputeUrgencies`, `prioritizeItems`, `urgencyKey`, `catalogUrgencies` / `saveCatalogUrgencies` e leitura de `aiUrgency` / `aiUrgencyConfidence` no agendamento em `src/planning/scheduling.ts`).
- Sugestões por ambiente no rodapé de **Meu enxoval** (`RoomSuggestions` e `src/planning/roomSuggestions.ts`).
- Mascote `Nino` e suas animações nas telas públicas, onboarding e páginas de acesso/assinatura.

### Testes, CI e documentação

- Removidos `tests/nino.mjs` e `tests/nino.spec.ts` e o script `test:nino` de `package.json`, `.github/workflows/ci.yml`, `scripts/verify-before-main.mjs` e `AGENTS.md`.
- Atualizados `tests/jev.mjs`, `tests/analytics.mjs`, `tests/ai-db.mjs`, `tests/catalog-db.mjs`, `tests/support/store-offline-server.mjs` e `tests/purchase-scheduling.spec.ts` (agora também afirma que `.pp-nino` e o título `Ajuda do Nino` não aparecem em Planejamento).
- Atualizado `design/inventario/inventario.md` (`T08` marcada como removida e poses em uso revisadas).

## Validação executada (2026-12-06)

- `npm run lint` (`tsc --noEmit`): passou (código de saída `0`).
- `POSTHOG_UPLOAD_SOURCEMAPS=false npm run build`: passou (`vite build`, `esbuild server/index.ts`, `copy-fiscal-schemas.mjs`).
- Testes unitários (`node --test`):
  - `npm run test:jev`: 14/14 passaram.
  - `npm run test:purchase-plan`: 29/29 passaram.
  - `npm run test:room-suggestions`: 4/4 passaram.
  - `npm run test:analytics`: 37/37 passaram.
  - `npm run test:app-routes`: 4/4 passaram.
- Testes de integração com PostgreSQL local (`127.0.0.1:5433`, schemas descartáveis, em série):
  - `npm run test:ai-db`: 6/6 etapas passaram.
  - `npm run test:catalog-db`: 10/10 etapas passaram.
  - `npm run test:planning-db`: 9/9 etapas passaram.
- Playwright contra `vite preview` local (`http://127.0.0.1:4179`):
  - `npx playwright test tests/purchase-scheduling.spec.ts tests/nino-motion.spec.ts`: 8/8 passaram (viewports `320`, `375` e `425 px`, sem overflow horizontal e sem renderização de `.pp-nino`).

## Estado

Concluído localmente em `homologacao`. Demais suítes completas de E2E/CI seguem pendentes de execução no pipeline (`.github/workflows/ci.yml`).
