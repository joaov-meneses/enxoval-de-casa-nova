// Dados da pessoa que vão ao modelo. Nomes de itens e ambientes (que, num enxoval compartilhado, outra pessoa pode ter
// escrito) e o perfil da casa nunca entram no `system`: vão num bloco delimitado da mensagem `user`, como dado.
import { ITEM_STATUS_META } from '../../src/itemStatus.ts';
import { NINO_SCREEN_LABELS, type NinoScreen } from '../../shared/nino.ts';
import type { JevProfile } from '../services/jev.ts';
import { formatCents, isLocked, itemsInCategory, type NinoSnapshot } from './tools.ts';

/** Lista compacta para o contexto do modelo. Acima do teto, o modelo usa buscar_itens. */
export const CONTEXT_ITEM_LIMIT = 120;
import { cleanUserText, CONTEXT_NAME_MAX } from './user-text.ts';
export { cleanUserText, CONTEXT_NAME_MAX } from './user-text.ts';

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

/** Tela aberta no app e, se houver, o cômodo aberto nela (id já conferido contra o enxoval). */
export interface NinoScreenContext {
  id: NinoScreen;
  roomId: string | null;
}

/** O bloco `<dados_da_lista>` da mensagem da pessoa. Recebe a lista já limpa por `sanitizeSnapshot`. */
export function buildNinoContext(snapshot: NinoSnapshot, profile: JevProfile | null, screen?: NinoScreenContext | null) {
  const nameOf = (id: string) => snapshot.categories.find(category => category.id === id)?.name ?? 'sem ambiente';
  const data = {
    // O nome do cômodo vem do banco, pelo id, e fica aqui dentro: nunca no `system`.
    ...(screen ? {
      tela_atual: {
        tela: NINO_SCREEN_LABELS[screen.id],
        ambiente_aberto: snapshot.categories.find(category => category.id === screen.roomId)?.name ?? null
      }
    } : {}),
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
