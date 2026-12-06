---
name: auditar-ui
description: Receita de auditoria de interface do Casa Mia combinando as skills de design disponíveis (impeccable, design:*) e Playwright. Use ao criar, mudar ou revisar uma tela.
---

# Auditar uma tela

1. **Base:** leia `DESIGN.md`, `PRODUCT.md` e `docs/branding-casa-mia.md`. Cores são `--cm-*` em `src/index.css`; tema Linho Terracota; fontes Fraunces + Nunito.
2. **Referências externas (melhorias visuais):** consulte 3 `DESIGN.md` aleatórios de `https://github.com/VoltAgent/awesome-design-md` e/ou os indicados pelo usuário via `npm run design:refs` (ex.: `npm run design:refs`, `npm run design:refs -- <slug>`, `npm run design:refs -- <slug> --random 3`). Filtre pela marca (`DESIGN.md` e `docs/branding-casa-mia.md`), traduza apenas padrões estruturais/UX para `--cm-*`, Fraunces + Nunito e nunca salve arquivos de terceiros no repositório.
3. **Crítica e polimento:** skill `impeccable` (critique, polish, audit).
4. **Acessibilidade:** skill `design:accessibility-review` (WCAG 2.1 AA: contraste, teclado, alvos de toque, leitor de tela).
5. **Hierarquia e consistência:** skill `design:design-critique`.
6. **Textos:** skill `design:ux-copy` para botões, erros e estados vazios.
7. **Captura e inventário:** skill `inventario-e-prototipo-telas`. Verifique em 320, 375 e 425 px.
8. **Teste:** Playwright (`npx playwright test tests/<tela>.spec.ts`). Respeite `prefers-reduced-motion`.

Para varrer várias telas, dispare um `revisor` por tela em paralelo (somente leitura) e junte os achados.
