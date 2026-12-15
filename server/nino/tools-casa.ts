// Leituras sobre a casa: perfil, o que falta, orçamento e plano de compras. O cálculo é o das telas
// (buildPurchasePlan e roomSuggestions): o modelo só redige. Nunca saem daqui cidade, nome ou e-mail de pessoa,
// loja, link, parcela, presente ou documento, nem a faixa de preço de um item sozinho.
import type Anthropic from '@anthropic-ai/sdk';
import { daysUntilMove, knowsRoom, roomSuggestions } from '../../src/listInsights.ts';
import { netPriceCents } from '../../src/itemStatus.ts';
import { formatMonth } from '../../src/planning/installments.ts';
import {
  buildPurchasePlan,
  currentWeek,
  formatWeekRange,
  matchCatalog,
  PERIODS,
  VERDICT_LABEL,
  weekLabel,
  type PeriodId,
  type PlannedItem,
  type PurchasePlan
} from '../../src/planning/purchasePlan.ts';
import { SPENDING_TIER_INFO } from '../../src/planning/spending.ts';
import type { NinoCategoryRef } from '../../shared/nino.ts';
import type { NinoDataSource, NinoPlanning } from './data.ts';
import {
  categoryName,
  findCategory,
  categoryList,
  formatCents,
  isLocked,
  LOCKED_READ_NOTE,
  longDate,
  resultLines,
  shownName,
  text,
  ToolInputError,
  type NinoSnapshot
} from './tool-input.ts';
import { cleanUserText } from './user-text.ts';

export const PLAN_PERIODS: Record<string, PeriodId> = {
  antes_da_mudanca: 'before',
  primeira_semana: 'week1',
  primeiro_mes: 'month1',
  meses_2_e_3: 'month3',
  meses_4_a_6: 'month6',
  depois_de_6_meses: 'later'
};

const roomParam = { type: 'string', description: 'Nome do ambiente. Sem ele, a casa toda.' } as const;

export const HOME_TOOL: Anthropic.Tool = {
  name: 'ver_perfil_da_casa',
  description: 'Perfil da casa: moradia, moradores, estado, perfil de gasto, data da mudança, teto mensal, papel da pessoa no enxoval e limites do plano.',
  strict: true,
  input_schema: { type: 'object', properties: {}, additionalProperties: false }
};

export const MISSING_TOOL: Anthropic.Tool = {
  name: 'o_que_falta',
  description: 'O que ainda falta: itens pendentes da lista, na ordem de compra, e itens comuns do cômodo que ainda não estão nela. Use para sugerir o que comprar ou o que está faltando.',
  strict: true,
  input_schema: { type: 'object', properties: { ambiente: roomParam }, additionalProperties: false }
};

export const BUDGET_TOOL: Anthropic.Tool = {
  name: 'orcamento',
  description: 'Orçamento: quanto já foi comprado, quanto está previsto, itens sem preço, faixa de referência da casa e meses que passam do teto mensal.',
  strict: true,
  input_schema: { type: 'object', properties: { ambiente: roomParam }, additionalProperties: false }
};

export const PLAN_TOOL: Anthropic.Tool = {
  name: 'plano_de_compras',
  description: 'Plano de compras por período em torno da mudança. Com periodo, lista os itens dele e quando comprar.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: { periodo: { type: 'string', enum: [...Object.keys(PLAN_PERIODS), 'esta_semana'] } },
    additionalProperties: false
  }
};

async function loadPlan(data: NinoDataSource) {
  const [planning, items] = await Promise.all([data.planning(), data.plannable()]);
  const plan = buildPurchasePlan(items, {
    tier: planning.spendingTier,
    moveDate: planning.moveDate,
    monthlyBudgetCents: planning.monthlyBudgetCents,
    now: data.now
  });
  return { planning, plan };
}

function optionalRoom(snapshot: NinoSnapshot, input: Record<string, unknown>): NinoCategoryRef | undefined {
  const name = text(input, 'ambiente', 60);
  if (!name) return undefined;
  const category = findCategory(snapshot, name);
  if (!category) throw new ToolInputError(`Não há ambiente "${name}". Ambientes: ${categoryList(snapshot)}.`);
  return category;
}

function entriesOf(snapshot: NinoSnapshot, plan: PurchasePlan, categoryId?: string): PlannedItem[] {
  return snapshot.items
    .filter(item => !categoryId || item.categoryId === categoryId)
    .flatMap(item => plan.byId.get(item.id) ?? []);
}

const byPurchaseOrder = (a: PlannedItem, b: PlannedItem) =>
  a.placement.week - b.placement.week
  || Number(b.meta.priority === 'essential') - Number(a.meta.priority === 'essential');

function timingNote(name: string) {
  const flags = matchCatalog(name)?.flags ?? '';
  return flags.includes('I') ? 'para a primeira noite' : flags.includes('U') ? 'para a primeira semana' : '';
}

export async function runHomeProfile(snapshot: NinoSnapshot, data: NinoDataSource) {
  const planning = await data.planning();
  const { profile } = data;
  const uf = profile?.uf?.trim().toUpperCase() ?? '';
  let move = 'não informada';
  if (planning.moveDate) {
    const days = daysUntilMove(planning.moveDate, data.now);
    move = `${longDate(planning.moveDate)} (${days > 0
      ? `faltam ${days} dias, cerca de ${Math.round(days / 7)} semanas`
      : days === 0 ? 'é hoje' : `foi há ${-days} dias`})`;
  }
  const { environments, itemsPerEnvironment } = snapshot.limits;
  return resultLines([
    `Moradia: ${profile ? cleanUserText(profile.housing, 20) : 'não informada'}.`,
    `Moradores: ${profile ? profile.people : 'não informado'}.`,
    `Estado: ${/^[A-Z]{2}$/.test(uf) ? uf : 'não informado'}.`,
    `Perfil de gasto: ${SPENDING_TIER_INFO[planning.spendingTier].label}.`,
    `Data da mudança: ${move}.`,
    `Teto mensal de gasto: ${planning.monthlyBudgetCents ? formatCents(planning.monthlyBudgetCents) : 'não informado'}.`,
    `Papel no enxoval: ${snapshot.role === 'owner' ? 'dono' : 'participante'}.`,
    environments === null && itemsPerEnvironment === null
      ? 'Plano sem limite de cômodos nem de itens.'
      : `Plano gratuito: ${environments ?? 'sem limite de'} cômodos abertos para editar e ${itemsPerEnvironment ?? 'sem limite de'} itens por cômodo.`
  ]);
}

export async function runMissing(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource) {
  const room = optionalRoom(snapshot, input);
  const { planning, plan } = await loadPlan(data);
  const pendingOf = (categoryId: string) => entriesOf(snapshot, plan, categoryId).filter(entry => entry.pending).sort(byPurchaseOrder);
  if (!room) {
    return resultLines([
      'O que falta por ambiente:',
      ...snapshot.categories.map(category => {
        const pending = pendingOf(category.id);
        const overdue = pending.filter(entry => entry.overdue).length;
        const suggestions = roomSuggestions(category.name, snapshot.items).slice(0, 3).map(suggestion => suggestion.name);
        return `- ${shownName(category.name)}${isLocked(snapshot, category.id) ? ` ${LOCKED_READ_NOTE}` : ''}: ${pending.length} para comprar`
          + `${overdue ? ` (${overdue} atrasados)` : ''}${suggestions.length ? `; comuns fora da lista: ${suggestions.join(', ')}` : ''}.`;
      })
    ]);
  }
  const pending = pendingOf(room.id);
  const lines = [`${shownName(room.name)}${isLocked(snapshot, room.id) ? ` ${LOCKED_READ_NOTE}` : ''}`];
  lines.push(pending.length ? `Na lista e ainda para comprar (${pending.length}):` : 'Nada da lista está pendente neste ambiente.');
  for (const entry of pending.slice(0, 12)) {
    const period = PERIODS.find(candidate => entry.placement.week >= candidate.fromWeek && entry.placement.week <= candidate.toWeek);
    lines.push(`- ${shownName(entry.item.name)}: ${period?.label ?? weekLabel(entry.placement.week)}`
      + `${entry.meta.priority === 'essential' ? ', essencial' : ''}${entry.overdue ? ', atrasado' : ''}`);
  }
  if (pending.length > 12) lines.push(`(mais ${pending.length - 12} na lista)`);
  if (!planning.moveDate) lines.push('Sem data da mudança, os períodos são relativos à semana da mudança.');
  if (!knowsRoom(room.name)) {
    lines.push('O catálogo não tem sugestões para este ambiente.');
  } else {
    const suggestions = roomSuggestions(room.name, snapshot.items).slice(0, 8);
    lines.push(suggestions.length ? 'Comuns neste cômodo que ainda não estão na lista:' : 'Os itens comuns deste cômodo já estão na lista.');
    for (const suggestion of suggestions) {
      const timing = timingNote(suggestion.name);
      lines.push(`- ${suggestion.name}${suggestion.essential ? ', essencial' : ''}${timing ? `, ${timing}` : ''}`);
    }
  }
  return resultLines(lines);
}

/** Abaixo disto, a faixa de referência seria a de um ou dois produtos, e pode vir de preços pagos por outras pessoas. */
const BAND_MIN_ITEMS = 3;

function budgetLines(planning: NinoPlanning, plan: PurchasePlan) {
  const lines = [`Teto mensal: ${planning.monthlyBudgetCents ? formatCents(planning.monthlyBudgetCents) : 'não informado'}.`];
  if (!planning.monthlyBudgetCents) return lines;
  if (!planning.moveDate) return [...lines, 'Sem data da mudança, não dá para ver mês a mês.'];
  if (!plan.budgetConflicts.length) return [...lines, 'Nenhum mês passa do teto.'];
  return [...lines, `Meses acima do teto: ${plan.budgetConflicts.slice(0, 12)
    .map(conflict => `${formatMonth(conflict.month)} (passa ${formatCents(conflict.excessCents)})`).join('; ')}.`];
}

export async function runBudget(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource) {
  const room = optionalRoom(snapshot, input);
  const { planning, plan } = await loadPlan(data);
  const entries = entriesOf(snapshot, plan, room?.id);
  const spent = entries.filter(entry => entry.item.status === 'bought').reduce((sum, entry) => sum + netPriceCents(entry.item), 0);
  const open = entries.filter(entry => entry.item.status === 'researching');
  const planned = open.reduce((sum, entry) => sum + netPriceCents(entry.item), 0);
  const unpriced = open.filter(entry => netPriceCents(entry.item) <= 0).length;
  const lines = [
    room ? `Orçamento de ${shownName(room.name)}:` : 'Orçamento da casa toda:',
    `Já comprado: ${formatCents(spent)}.`,
    `Previsto para o que falta: ${formatCents(planned)} em ${open.length} itens pendentes (${unpriced} sem preço).`
  ];
  // Só a soma da casa e com itens suficientes: a faixa de poucos itens seria a faixa daqueles itens.
  if (!room) {
    const { minCents, maxCents } = plan.totals.band;
    if (open.length >= BAND_MIN_ITEMS) lines.push(`Faixa de referência da casa no perfil ${SPENDING_TIER_INFO[planning.spendingTier].label}: de ${formatCents(minCents)} a ${formatCents(maxCents)}.`);
    lines.push(...budgetLines(planning, plan));
  } else {
    lines.push(`Teto mensal da casa: ${planning.monthlyBudgetCents ? formatCents(planning.monthlyBudgetCents) : 'não informado'}.`);
  }
  return resultLines(lines);
}

export async function runPurchasePlan(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource) {
  const wanted = text(input, 'periodo')?.toLowerCase();
  if (wanted && wanted !== 'esta_semana' && !Object.hasOwn(PLAN_PERIODS, wanted))
    throw new ToolInputError(`"periodo" precisa ser um destes: ${[...Object.keys(PLAN_PERIODS), 'esta_semana'].join(', ')}.`);
  const { planning, plan } = await loadPlan(data);
  const { moveDate } = planning;
  const dateNote = moveDate ? [] : ['Sem data da mudança, as semanas são relativas à semana da mudança.'];
  if (!wanted) {
    const lines = plan.periods.filter(summary => summary.entries.length > 0).map(summary =>
      `- ${summary.period.label}: ${summary.pendingCount} pendentes${summary.overdueCount ? ` (${summary.overdueCount} atrasados)` : ''}, `
      + `previsto ${formatCents(summary.plannedCents)}, `
      + `${summary.pendingCount >= BAND_MIN_ITEMS ? `faixa de ${formatCents(summary.band.minCents)} a ${formatCents(summary.band.maxCents)}, ` : ''}`
      + `${VERDICT_LABEL[summary.verdict]}.`);
    return resultLines([...dateNote, ...(lines.length ? lines : ['Ainda não há itens para planejar.'])]);
  }
  let title: string;
  let entries: PlannedItem[];
  if (wanted === 'esta_semana') {
    if (!moveDate) return 'Sem data da mudança não dá para saber o que é desta semana.';
    const week = currentWeek(moveDate, data.now);
    title = 'Para comprar esta semana (com os atrasados)';
    entries = [...plan.byId.values()].filter(entry => entry.pending && entry.placement.week <= week);
  } else {
    const summary = plan.periods.find(candidate => candidate.period.id === PLAN_PERIODS[wanted])!;
    title = summary.period.label;
    entries = summary.entries.filter(entry => entry.pending);
  }
  entries.sort(byPurchaseOrder);
  const categoryOf = new Map(snapshot.items.map(item => [item.id, categoryName(snapshot, item.categoryId)]));
  return resultLines([
    ...dateNote,
    entries.length ? `${title}: ${entries.length} pendentes.` : `${title}: nada pendente.`,
    ...entries.slice(0, 15).map(entry =>
      `- ${shownName(entry.item.name)} (${shownName(categoryOf.get(entry.item.id) ?? 'sem ambiente')}): `
      + `${moveDate ? formatWeekRange(moveDate, entry.placement.week) : weekLabel(entry.placement.week)}`
      + `${entry.overdue ? ', atrasado' : ''}. ${entry.placement.reason}`),
    ...(entries.length > 15 ? [`(mais ${entries.length - 15})`] : [])
  ]);
}
