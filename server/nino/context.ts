// Dados da pessoa que vão ao modelo. Nomes de itens e ambientes (que, num enxoval compartilhado, outra pessoa pode ter
// escrito) e o perfil da casa nunca entram no `system`: vão num bloco delimitado da mensagem `user`, como dado.
import { ITEM_STATUS_META } from '../../src/itemStatus.ts';
import type { JevProfile } from '../services/jev.ts';
import { formatCents, isLocked, itemsInCategory, type NinoSnapshot } from './tools.ts';

/** Lista compacta para o contexto do modelo. Acima do teto, o modelo usa buscar_itens. */
export const CONTEXT_ITEM_LIMIT = 120;
export const CONTEXT_NAME_MAX = 60;

// Controle, formatação (largura zero, direção do texto, tags U+E00xx), quebras de linha, uso privado e substitutos soltos.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu;

/**
 * Limpa um texto escrito pela pessoa e corta por code point. Sem "…" no fim: o modelo pode citar o nome cortado e a
 * busca por trecho continua achando o item.
 */
export function cleanUserText(value: string, max: number) {
  const clean = value.normalize('NFC').replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('').trim() || '(sem nome)';
}

/** Cópia da lista com os nomes limpos, para o contexto e para os resultados das ferramentas. */
export function sanitizeSnapshot(snapshot: NinoSnapshot): NinoSnapshot {
  return {
    ...snapshot,
    categories: snapshot.categories.map(category => ({ ...category, name: cleanUserText(category.name, CONTEXT_NAME_MAX) })),
    items: snapshot.items.map(item => ({ ...item, name: cleanUserText(item.name, CONTEXT_NAME_MAX) }))
  };
}

function profileData(profile: JevProfile | null) {
  if (!profile) return null;
  // O estado vem do onboarding como texto livre: só passa se for uma sigla.
  const uf = profile.uf?.trim().toUpperCase() ?? '';
  return {
    moradia: profile.housing,
    moradores: profile.people,
    estado: /^[A-Z]{2}$/.test(uf) ? uf : null,
    gasto: cleanUserText(profile.spendingTier, 20),
    semanas_para_mudanca: profile.weeksToMove ?? null
  };
}

/** O bloco `<dados_da_lista>` da mensagem da pessoa. Recebe a lista já limpa por `sanitizeSnapshot`. */
export function buildNinoContext(snapshot: NinoSnapshot, profile: JevProfile | null) {
  const nameOf = (id: string) => snapshot.categories.find(category => category.id === id)?.name ?? 'sem ambiente';
  const data = {
    perfil: profileData(profile),
    ambientes: snapshot.categories.map(category => ({
      nome: category.name,
      itens: itemsInCategory(snapshot, category.id),
      trancado: isLocked(snapshot, category.id)
    })),
    ...(snapshot.items.length > CONTEXT_ITEM_LIMIT
      ? { total_itens: snapshot.items.length }
      : {
          itens: snapshot.items.map(item => ({
            id: item.id,
            nome: item.name,
            ambiente: nameOf(item.categoryId),
            situacao: ITEM_STATUS_META[item.status]?.label ?? item.status,
            preco: item.priceCents === null ? null : formatCents(item.priceCents),
            quantidade: item.quantity
          }))
        })
  };
  // Sem "<" e ">" no JSON, nenhum nome fecha o bloco.
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<dados_da_lista>\n${json}\n</dados_da_lista>`;
}
