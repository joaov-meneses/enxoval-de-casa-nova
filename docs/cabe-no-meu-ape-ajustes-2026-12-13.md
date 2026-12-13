# Cabe no meu apê: ajustes do diálogo de medidas (2026-12-13)

## O que mudou
- Cômodo inteiro: "Profundidade" virou "Comprimento" (campo, erro, aviso e resumo L × A × C). Nicho e item continuam com "Profundidade".
- Os três tipos de espaço ficam numa linha só, com a mesma altura.
- O nome do cômodo sugere os ambientes já cadastrados em botões abaixo do campo (a lista nativa do navegador saía do diálogo) e aceita texto livre.
- O título do diálogo não usa mais o nome do ambiente ("Anote as medidas" / "Medidas anotadas"); o ambiente vai no texto abaixo.

## Como validar
`npm run lint`, `node --import tsx --test tests/fit.mjs`, `npm run test:fit-ui` e conferência em 320, 375 e 425 px.

## Estado
Implementado na `develop`.
