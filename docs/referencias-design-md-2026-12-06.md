# Referências visuais sob demanda com awesome-design-md (06/12/2026)

## O que mudou
- **Script CLI (`scripts/fetch-design-refs.mjs`)**:
  - Consulta sob demanda arquivos `DESIGN.md` do catálogo remoto `https://github.com/VoltAgent/awesome-design-md` sem copiar referências de terceiros para dentro do repositório (quando salvo localmente, grava apenas em `os.tmpdir()/casamia-design-refs`).
  - Por padrão (`npm run design:refs`), sorteia **3 referências aleatórias distintas** usando `crypto.randomInt`.
  - Aceita slugs indicados pelo usuário (ex.: `anthropic`, `linear`, resolvendo automaticamente sufixos como `linear.app`) sozinhos ou combinados com `--random <n>`.
  - Faz fallback para a lista do `README.md` caso a API REST do GitHub retorne erro ou limite de requisições.
  - Extrai descrição e índice de seções `##` com faixa de linhas, com suporte a `--sections`, `--full`, `--list` e `--no-save`.
- **Scripts em `package.json`**:
  - `npm run design:refs`: executa `node scripts/fetch-design-refs.mjs`.
  - `npm run test:design-refs`: executa os testes unitários offline em `tests/design-refs.mjs`.
- **Instruções e skills para agentes**:
  - `AGENTS.md`: registra o comando `npm run design:refs` e a regra de consultar 3 `DESIGN.md` aleatórios e/ou os indicados pelo usuário antes de melhorias visuais, filtrando e traduzindo tudo para `DESIGN.md` (`--cm-*`, tema Linho Terracota, Fraunces + Nunito) e `docs/branding-casa-mia.md`.
  - `.agents/skills/auditar-ui/SKILL.md` e `.claude/skills/auditar-ui/SKILL.md`: passam a incluir a consulta às referências externas com filtro da marca antes da auditoria.
  - `.agents/skills/analise-referencias-ux/SKILL.md` e `.claude/skills/analise-referencias-ux/SKILL.md`: documentam o uso de `npm run design:refs` para buscar `DESIGN.md` de referência.
- **Testes (`tests/design-refs.mjs`)**:
  - Cobre `parseArgs`, `resolveSlug`, `selectRandomSlugs`, `parseSlugsFromReadme` e `extractMetadataAndSections` de forma 100% offline.

## Exemplos de uso
- `npm run design:refs` — sorteia 3 `DESIGN.md` aleatórios e salva cópias apenas na pasta temporária do sistema.
- `npm run design:refs -- anthropic linear` — busca apenas os slugs indicados.
- `npm run design:refs -- anthropic --random 3` — busca `anthropic` + 3 aleatórios distintos.
- `npm run design:refs -- anthropic --sections Layout,Components` — imprime diretamente as seções escolhidas.
- `npm run design:refs -- --list` — lista todos os slugs disponíveis no catálogo remoto.

## Como validar
- `npm run test:design-refs`
- `npm run design:refs -- --list`
- `npm run design:refs`
- `npm run design:refs -- anthropic linear --random 1 --sections Layout`
- `npm run lint`

## Estado
Implementado para consulta sob demanda pelos agentes durante melhorias visuais e auditorias de interface, mantendo o repositório livre de arquivos `DESIGN.md` de terceiros.
