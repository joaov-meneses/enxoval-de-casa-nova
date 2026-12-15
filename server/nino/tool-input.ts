// Base comum das ferramentas do Nino: tipos da foto do enxoval, leitura e validação dos argumentos do modelo, busca
// de ambiente e item pelo nome e as marcas do plano gratuito. Fica à parte para os arquivos de cada área não
// dependerem uns dos outros.
import { MAX_ITEM_NAME_LENGTH } from '../../src/data.ts';
import { foldText } from '../../src/catalog/normalize.ts';
import { longDate } from '../../src/nino/labels.ts';
import type { ItemStatus } from '../../src/itemStatus.ts';
import type { NinoCategoryRef, NinoProposal } from '../../shared/nino.ts';
import { cleanUserText, CONTEXT_NAME_MAX } from './user-text.ts';

export interface NinoItem {
  id: string;
  name: string;
  categoryId: string;
  status: ItemStatus;
  priceCents: number | null;
  quantity: number;
}

export interface NinoSnapshot {
  categories: NinoCategoryRef[];
  items: NinoItem[];
  /** Limites do plano do dono do enxoval (nulo: sem limite). */
  limits: { environments: number | null; itemsPerEnvironment: number | null };
  /** Cômodos trancados no plano gratuito: dá para consultar, não para mudar. */
  lockedCategoryIds?: string[];
  /** Vagas livres para abrir ou criar cômodo no gratuito (nulo ou ausente: sem limite, ou desconhecido). */
  freeRoomSlots?: number | null;
  /** Papel da pessoa no enxoval. Ausente vale participante, o mais restritivo. */
  role?: 'owner' | 'editor';
}

/** Palpite de ambiente e de item repetido para um nome novo: catálogo primeiro, depois o Jev. */
export interface NinoAssessment {
  category: NinoCategoryRef | null;
  source: 'catalogo' | 'jev' | null;
  overlapsWith: string | null;
}
export type NinoAssessor = (name: string, snapshot: NinoSnapshot) => Promise<NinoAssessment>;

export type ToolOutcome =
  | { kind: 'result'; content: string }
  | { kind: 'error'; content: string }
  | { kind: 'proposal'; proposal: NinoProposal };

export const MAX_PRICE_REAIS = 1_000_000;
export const MAX_QUANTITY = 999;

/** Situação como a pessoa fala, e como o app grava. */
export const STATUS_WORDS: Record<string, ItemStatus> = {
  pesquisando: 'researching',
  comprado: 'bought',
  recebido: 'received',
  ja_tenho: 'owned'
};
export const STATUS_ENUM = Object.keys(STATUS_WORDS);

export class ToolInputError extends Error {}

export function text(input: Record<string, unknown>, key: string, max = MAX_ITEM_NAME_LENGTH): string | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ToolInputError(`"${key}" precisa ser texto.`);
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw new ToolInputError(`"${key}" pode ter no máximo ${max} caracteres.`);
  return trimmed;
}

export function reaisToCents(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_PRICE_REAIS)
    throw new ToolInputError(`"${key}" precisa ser um valor em reais entre 0 e ${MAX_PRICE_REAIS}.`);
  return Math.round(value * 100);
}

export function quantity(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_QUANTITY)
    throw new ToolInputError(`"${key}" precisa ser um número inteiro de 1 a ${MAX_QUANTITY}.`);
  return value;
}

export function status(input: Record<string, unknown>, key: string): ItemStatus | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !(value in STATUS_WORDS))
    throw new ToolInputError(`"${key}" precisa ser uma destas: ${STATUS_ENUM.join(', ')}.`);
  return STATUS_WORDS[value];
}

/** Nome escrito por uma pessoa do enxoval, como vai num resultado de ferramenta. */
export function shownName(name: string) {
  return cleanUserText(name, CONTEXT_NAME_MAX);
}

export const LOCKED_ROOM_WARNING = 'Este cômodo está trancado no plano gratuito.';

export function isLocked(snapshot: NinoSnapshot, categoryId: string | null | undefined) {
  return Boolean(categoryId) && (snapshot.lockedCategoryIds ?? []).includes(categoryId!);
}

/** Aviso e marca de cômodo trancado numa proposta. */
export function lockedExtras(snapshot: NinoSnapshot, ...categoryIds: string[]) {
  return categoryIds.some(id => isLocked(snapshot, id)) ? { warnings: [LOCKED_ROOM_WARNING], lockedRoom: true } : null;
}

export function formatCents(cents: number | null) {
  if (cents === null) return 'sem preço';
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function categoryName(snapshot: NinoSnapshot, id: string) {
  return snapshot.categories.find(category => category.id === id)?.name ?? 'sem ambiente';
}

export function itemsInCategory(snapshot: NinoSnapshot, categoryId: string) {
  return snapshot.items.filter(item => item.categoryId === categoryId).length;
}

export function categoryList(snapshot: NinoSnapshot) {
  return snapshot.categories.map(category => category.name).join(', ');
}

/** Acha o ambiente pelo nome: igual (sem acento e maiúsculas) primeiro, depois um que contenha o termo. */
export function findCategory(snapshot: NinoSnapshot, name: string): NinoCategoryRef | undefined {
  const wanted = foldText(name);
  // Reject collisions in names displayed to the model, even when one original is an exact match.
  const shown = snapshot.categories.filter(category => foldText(cleanUserText(category.name, CONTEXT_NAME_MAX)) === wanted);
  if (shown.length > 1) throw new ToolInputError('Ambientes com nomes semelhantes: esclareça qual deles.');
  const exact = snapshot.categories.filter(category => foldText(category.name) === wanted);
  const matches = exact.length ? exact : wanted.length >= 3
    ? snapshot.categories.filter(category => foldText(category.name).includes(wanted) || wanted.includes(foldText(category.name)))
    : [];
  if (matches.length > 1) throw new ToolInputError('Há mais de um ambiente com esse nome. Pergunte à pessoa qual deles.');
  return matches[0];
}

/** Ambiente que precisa existir: sem ele, o erro lista os que há. */
export function requireCategory(snapshot: NinoSnapshot, name: string): NinoCategoryRef {
  const category = findCategory(snapshot, name);
  if (!category) throw new ToolInputError(`Não há ambiente "${name}". Ambientes: ${categoryList(snapshot)}.`);
  return category;
}

/** Acha um item pelo id ou pelo nome. Mais de um parecido vira erro com as opções, para o modelo perguntar. */
export function findItem(snapshot: NinoSnapshot, reference: string): NinoItem {
  const byId = snapshot.items.find(item => item.id === reference);
  if (byId) return byId;
  const wanted = foldText(reference);
  const exact = snapshot.items.filter(item => foldText(item.name) === wanted);
  if (exact.length === 1) return exact[0];
  const partial = exact.length > 1 ? exact : snapshot.items.filter(item => {
    const name = foldText(item.name);
    return wanted.length >= 3 && (name.includes(wanted) || wanted.includes(name));
  });
  if (partial.length === 1) return partial[0];
  if (partial.length === 0)
    throw new ToolInputError(`Não há item parecido com "${reference}" na lista. Pergunte à pessoa qual item é, ou use buscar_itens.`);
  const options = partial.slice(0, 6).map(item => `${item.name} (${categoryName(snapshot, item.categoryId)}, id ${item.id})`).join('; ');
  throw new ToolInputError(`Há mais de um item que combina com "${reference}": ${options}. Pergunte à pessoa qual deles.`);
}

export { longDate };

/** Resultado de leitura: no máximo 25 linhas, cada uma curta. */
export const MAX_RESULT_LINES = 25;
export function resultLines(lines: string[]) {
  const shown = lines.length > MAX_RESULT_LINES
    ? [...lines.slice(0, MAX_RESULT_LINES - 1), `(há mais ${lines.length - MAX_RESULT_LINES + 1} linhas)`]
    : lines;
  return shown.map(line => cleanUserText(line, 300)).join('\n');
}

export const LOCKED_READ_NOTE = '(trancado no plano gratuito: dá para ver, não para mudar)';
