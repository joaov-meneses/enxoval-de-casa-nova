# Chá de Casa Nova — Hub Único Mobile-First (2026-12-06)

## O que mudou

A tela de gestão do Chá de Casa Nova (`/app/:id/cha`, em `src/routes/HousewarmingRoute.tsx` e `src/housewarming.css`) foi redesenhada com foco **mobile-first** no formato **Hub Único: Checklist + Gaveta de Presentes + Recados**:

- **Cabeçalho compacto e alternância segmentada:** mantém o título `Chá de Casa Nova`, o selo de status (`Rascunho` / `Convite no ar`) e, abaixo de `1024px`, alternância rápida entre **Montar Chá** e **Recados e reservas** (com contador de novidades não lidas). Em telas maiores (`>= 1024px`), as duas áreas ficam lado a lado.
- **Barra "No ar" de 1 toque:** quando o convite está publicado, exibe o link `/cha/:slug`, botão de copiar em um toque e atalho para abrir a página pública.
- **Roteiro em Checklist de 3 etapas:** substitui o formulário único longo por 3 cartões tocáveis (`1. Convite e data`, `2. Presentes da lista`, `3. Pix e publicação`) com indicador de progresso.
- **Gavetas (Bottom Sheet no mobile / Modal no desktop):** cada etapa abre em uma gaveta focada (`Dialog` com `.housewarming-sheet-dialog`). A gaveta de presentes inclui busca, filtro horizontal por cômodo, linhas com alvo de toque `>= 44px` (`50px` de altura mínima) e botão fixo na zona do polegar (`Confirmar presentes (N)`).
- **Ajustes de largura mínima (`320px`):** correção de quebra de linha no botão `Marcar as novidades visíveis como lidas` e grid `minmax(0, 1fr)` nas abas para evitar rolagem horizontal.
- **Endereço `/cha/:codigo/:nome` e normalização automática:** cada Chá recebe um `public_code` aleatório de 8 caracteres (`server/housewarmingSchema.ts` / `server/housewarming.ts`) e a restrição de unicidade de `slug` foi removida, permitindo que vários casais usem o mesmo nome na URL (ex.: `/cha/a1b2c3d4/matheus-e-ana`). O campo **Nome do link** aceita espaços, maiúsculas, acentos e `&`, normalizando automaticamente no cliente e no servidor (links legados `/cha/:slug` continuam compatíveis).
- **Chave Pix brasileira (DDD sem `+55` e CNPJ alfanumérico):** em `server/housewarmingPix.ts`, `server/housewarmingSchema.ts`, `src/housewarming.ts` e `src/routes/HousewarmingRoute.tsx`, celulares com DDD (ex.: `(11) 99999-8888`) são normalizados automaticamente para `+5511999998888`, e foi adicionado o tipo `cnpj` com validação dos dígitos verificadores para CNPJ numérico e alfanumérico.
- **Página pública do convidado (`/cha/:codigo/:nome`, `src/components/HousewarmingPage.tsx`):** redesenhada com **Cartão-Postal** compacto no topo, **Hub do Convidado** com duas abas (**Presentes** e **Pix**, quando Pix estiver ativo), **vitrine em 2 colunas no mobile** (`<= 900px`) com filtro **Só disponíveis** e por ambiente, **Pix inline** (QR Code + Copia e Cola + envio opcional de recado junto ao Pix), **barra fixa inferior no mobile** e remoção da seção avulsa de recado (recados agora acompanham a reserva de presente ou o Pix).
- **Respeito a `prefers-reduced-motion`:** mantido em `src/housewarming.css`.

## Como validar

1. `npm run lint` (`tsc --noEmit`)
2. `npm run build`
3. `npm run test:housewarming`
4. `npx playwright test tests/housewarming.spec.ts` (cobrindo `320px`, `375px`, `425px` e `1440px`, sem rolagem horizontal e sem violações graves/críticas no `AxeBuilder`).

## Estado

- Implementado e validado localmente em `320px`, `375px`, `425px` e `1440px` com mocks de API no Playwright; validação em servidor completo com Postgres (`npm run test:housewarming-db`) e execução no CI pendentes.
