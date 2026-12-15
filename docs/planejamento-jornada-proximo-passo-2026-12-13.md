# Planejamento na jornada do próximo passo

**Data:** 13/12/2026
**Estado:** integrado na `develop`. O que passou e o que fica pendente está no fim.

## O que mudou

A tela Planejamento era uma página longa, com configurações, orçamento, etapas de compra e "Até a chave" empilhados e várias seções que abriam no próprio lugar. Agora o início mostra uma coisa por vez, e o resto fica em subtelas e folhas curtas. API e banco não mudaram.

**Início** (`/app/:enxovalId/plano`):

- título "Faltam N meses para a chave", a previsão e o resumo do mês;
- um cartão **Seu próximo passo** (primeira etapa em aberto, as que ficaram para trás antes), com **Marcar como feita** (aviso com **Desfazer**; a seguinte assume), **Ver detalhes** e, na etapa de medir, **Anotar medidas**;
- atalhos **Minha mudança**, **Dinheiro** e **Ambientes e medidas**, e **Ver tudo até a chave**;
- sem etapa em aberto, "Tudo em dia por aqui" com **Adicionar etapa**;
- no celular (`< 640 px`), as ações dos cartões do início (`.plan-card .plan-actions`) empilham em largura total para manter alinhamento e hierarquia sem quebras tortas.

### Subtelas e endereços

| Caminho depois de `/plano` | Tela | Volta para |
| --- | --- | --- |
| (vazio) | Início | |
| `previsao` | Fluxo guiado | Início |
| `mudanca` | Minha mudança | Início |
| `dinheiro` | Dinheiro | Início |
| `dinheiro/mes/AAAA-MM` | Compras do mês | Dinheiro |
| `dinheiro/etapas` | Etapas até a casa pronta | Dinheiro |
| `dinheiro/etapas/{antes, primeira-semana, primeiro-mes, meses-2-e-3, meses-4-a-6, depois}` | Período | Etapas de compra |
| `ambientes` | Ambientes e medidas | Início |
| `ate-a-chave` | Tudo até a chave | Início |
| `ate-a-chave/etapa/:id` | Detalhe da etapa | Tudo até a chave |

Cada subtela tem título, **Voltar**, foco no título e rolagem no topo. O botão voltar do aparelho funciona, recarregar mantém a tela e a barra inferior volta ao início. Aberta por link direto, **Voltar** troca para a tela de cima em vez de sair do app. Caminho desconhecido cai na tela inicial do app.

### O que havia antes e onde ficou

| Antes, na tela única | Agora |
| --- | --- |
| Data da mudança (campo nativo) e "Ainda não sei" | Minha mudança, com o `DatePicker` do projeto; "Limpar" no calendário apaga a data |
| Estado e cidade, com as características da cidade | Minha mudança (características visíveis na linha e edição na folha "Cidade") e fluxo guiado |
| Perfil de gasto e faixa do enxoval | Minha mudança (detalhe e faixa visíveis na linha e edição na folha "Perfil de gasto") |
| Resumo (faixa de referência, você planejou, já investimos) | Dinheiro |
| Conflitos de orçamento | Aviso em Dinheiro; detalhe em Etapas de compra |
| Orçamento mensal, gráfico e parcelas | Dinheiro. O gráfico pagina 4 meses no celular (6 em telas largas); "Ver em tabela" abre uma folha |
| Compras de um mês | Toque no mês do gráfico, ou "Compras de <mês>" |
| Períodos de compra em sanfona | Lista em Etapas de compra; cada período é uma tela, com a troca de semana e "Por que esta semana? Ajustar" |
| Sugestões da cidade | Etapas de compra > folha "N sugestões para quem mora em ..." |
| "Como a semana é sugerida?" | Etapas de compra > folha |
| Seção "Até a chave" no topo | Próximo passo no Início; linha do tempo em Tudo até a chave |
| Marcar feita, mudar o mês, esconder, "O que conferir", anotar medidas | Detalhe da etapa (marcar feita também na linha do tempo) |
| Etapas escondidas, adicionar etapa, mudar a previsão | Rodapé de Tudo até a chave |
| Medidas dos cômodos | Ambientes e medidas (e adicionar ambiente) |
| Meu condomínio | Cartão em Minha mudança; o do Meu Lar não mudou |

## Fluxo guiado: perguntar só o que falta

Até três passos puláveis: chaves (e data da mudança), estado e cidade, perfil de gasto. O critério (`src/planning/planSetup.ts`):

- **Lugar e perfil** contam como respondidos quando o enxoval tem estado, ou seja, passou pelo onboarding. Não perguntamos duas vezes.
- **Chaves** só aparecem para quem pode informar a previsão (quem criou o enxoval) e ainda não informou.
- **Data da mudança** entra no passo das chaves apenas para quem não passou pelo onboarding e não tem data.

Cada passo salva sozinho; se falhar, o erro aparece no próprio passo.

**"Ainda não sei"** grava `casamia:plano:chaves-adiadas:<enxovalId>` no `localStorage`: o cartão de abertura vira um lembrete menor até a previsão ser informada. É uma preferência do aparelho; em outro aparelho o cartão maior volta a aparecer.

## Celular, menus e controles

- Nada se expande no lugar: subtelas e folhas com no máximo 88% da altura e rolagem interna.
- `Select` e `DatePicker` calculam a margem de colisão pela barra inferior (`src/components/popoverCollision.ts`).
- Nenhum `<select>`, `input type=date`, `datalist`, `details` ou diálogo do navegador nas telas do planejamento.
- Alvos de 44 px, texto a partir de 14 px, campos com 16 px, `prefers-reduced-motion` respeitado.
- Limitação: em 320 px, os dias do calendário ficam com cerca de 42 px de largura (44 px de altura).

## Código

- `shared/planRoute.ts` (subtelas e modelos sem identificadores), usado por `shared/appRoute.ts`.
- `src/components/PurchasePlan.tsx` monta a subtela; as telas ficam em `src/components/plan/`; a linha do tempo em `src/components/HandoverPlan.tsx`.
- `src/hooks/useWorkspace.tsx`: `planScreen`, `navigatePlan` e `planBack`.

## Referências de design

Sorteadas com `npm run design:refs`: **dji**, **bugatti** e **mastercard**, usadas só como inspiração de estrutura.

- **dji:** escolhas em cartões tocáveis empilhados e uma ação principal fácil de achar. Virou as linhas-atalho e as opções de perfil.
- **bugatti:** um assunto por vez, com muito respiro. Reforçou o início com um único cartão de próximo passo.
- **mastercard:** nada aproveitado.

Cores, fontes, logos, textos e fotografia dessas marcas ficaram de fora: tudo usa os tokens `--cm-*`, Fraunces e Nunito.

## Como validar

```bash
npm run lint && npm run build
npm run test:app-routes && npm run test:purchase-plan && npm run test:handover
npm run test:room-suggestions && npm run test:analytics
DATABASE_URL=... npm run test:planning-db && DATABASE_URL=... npm run test:handover-db

npm run dev   # em outro terminal
npx playwright test tests/planning-journey.spec.ts tests/planning-interactions.spec.ts tests/purchase-scheduling.spec.ts
postman simulation run postman/simulations/app-routes.sim.yaml --port 4906 --no-history   # em outro terminal
npx playwright test tests/app-routes.spec.ts
HANDOVER_UI_URL=http://localhost:3000 npm run test:handover-ui
```

Na mão, em 320, 375 e 425 px: informar a previsão, marcar o próximo passo e desfazer, abrir cada atalho, voltar com o botão do aparelho e abrir os menus de estado, cidade e semana.

## Estado da validação

Passou localmente após o ajuste de posicionamento mobile em `plan.css` (14/12/2026):

- `lint`, `build`;
- `npx playwright test tests/planning-journey.spec.ts` (`16/16`, em 320, 375 e 425 px, incluindo empilhamento uniforme das ações em `.plan-card.is-next`);
- `test:handover-ui` (`320px` a `768px`).

Passou localmente em 13/12/2026 (no commit anterior `fa1c27d` na `develop`):

- `lint`, `build`, `test:app-routes` (6/6), `test:purchase-plan` (35/35), `test:room-suggestions` (4/4), `test:handover` (12/12), `test:analytics` (37/37);
- Playwright com o app servido pelo Vite e a API simulada: 96/96 passando (`planning-journey`, `planning-interactions`, `purchase-scheduling`, `app-routes` com simulação Postman, `enxoval-value`, `shadcn-ui`, `housewarming`, `app-critique`);
- `test:handover-ui` (320 a 768 px, contra o Vite).

Passou no commit base da branch (`5e8f581`, antes dos ajustes finais em `HandoverPlan.tsx`, `MyMove.tsx` e CSS):

- `test:planning-db` e `test:handover-db`, num Postgres descartável em contêiner;
- `test:fit-ui`;
- `workspace-interactions` (menos os três abaixo) e conferência visual em capturas de 320 px.

Falha que já existe em `develop` (reproduzida lá, sem relação com o Planejamento):

- três testes de `tests/workspace-interactions.spec.ts` (atualizar ao puxar a lista e os painéis do celular);
- `test:locked-rooms-ui` (não encontra o botão do cômodo trancado).

Pendente: CI e conferência em aparelho físico (teclado real e áreas seguras do iPhone; aqui o teclado foi simulado reduzindo a altura da janela).
