// Ferramentas do Nino. As de leitura respondem na hora sobre uma cópia da lista; as de escrita nunca gravam:
// viram uma proposta que a pessoa confirma no app. Regras fixas (limites do plano, item repetido, ambiente) ficam
// aqui, em código, e não no modelo. Este é o registro (ordem e esquemas); a casa, as medidas e os ambientes estão em
// tools-casa.ts, tools-medidas.ts e tools-ambientes.ts.
import { randomUUID } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { foldText } from '../../src/catalog/normalize.ts';
import { ITEM_STATUS_META, type ItemStatus } from '../../src/itemStatus.ts';
import type {
  NinoAction,
  NinoCategoryRef,
  NinoCreateAction,
  NinoProposal,
  NinoReadTool,
  NinoWriteTool
} from '../../shared/nino.ts';
import { NINO_READ_TOOLS, NINO_WRITE_TOOLS } from '../../shared/nino.ts';
import type { NinoDataSource } from './data.ts';
import {
  categoryList,
  categoryName,
  findCategory,
  findItem,
  formatCents,
  isLocked,
  itemsInCategory,
  LOCKED_ROOM_WARNING,
  lockedExtras,
  quantity,
  reaisToCents,
  status,
  STATUS_ENUM,
  text,
  ToolInputError,
  type NinoAssessment,
  type NinoAssessor,
  type NinoItem,
  type NinoSnapshot,
  type ToolOutcome
} from './tool-input.ts';
import { BUDGET_TOOL, HOME_TOOL, MISSING_TOOL, PLAN_TOOL, runBudget, runHomeProfile, runMissing, runPurchasePlan } from './tools-casa.ts';
import { FIT_TOOL, MEASURES_TOOL, NOTE_MEASURES_TOOL, proposeMeasures, runFits, runMeasures } from './tools-medidas.ts';
import {
  CREATE_ROOM_TOOL,
  MOVE_DATE_TOOL,
  proposeCreateRoom,
  proposeMoveDate,
  proposeRenameRoom,
  RENAME_ROOM_TOOL
} from './tools-ambientes.ts';

export {
  findCategory,
  findItem,
  formatCents,
  isLocked,
  itemsInCategory,
  LOCKED_ROOM_WARNING,
  STATUS_WORDS,
  type NinoAssessment,
  type NinoAssessor,
  type NinoItem,
  type NinoSnapshot,
  type ToolOutcome
} from './tool-input.ts';

const itemParam = {
  type: 'string',
  description: 'Nome do item como está na lista (ou o id que apareceu numa busca).'
} as const;

const LIST_READ_TOOLS: Anthropic.Tool[] = [
  {
    name: 'buscar_itens',
    description: 'Procura itens na lista do enxoval. Use antes de editar, mover ou marcar um item quando não tiver certeza do nome exato, e para responder perguntas sobre a lista.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        termo: { type: 'string', description: 'Parte do nome do item.' },
        ambiente: { type: 'string', description: 'Nome do ambiente para filtrar.' },
        situacao: { type: 'string', enum: STATUS_ENUM, description: 'Filtra pela situação.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'resumo_da_lista',
    description: 'Totais da lista: quantos itens por ambiente e situação, quanto já foi comprado e quanto falta, em reais.',
    strict: true,
    input_schema: { type: 'object', properties: {}, additionalProperties: false }
  }
];

const ITEM_WRITE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'criar_item',
    description: 'Propõe um item novo na lista. Não salva: a pessoa confirma no app. Chame uma vez por item. Deixe ambiente vazio se a pessoa não disse e você não tem certeza: o app decide ou pergunta.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        nome: { type: 'string', description: 'Nome curto do produto, sem preço nem quantidade. Ex.: "Jogo de toalhas".' },
        ambiente: { type: 'string', description: 'Ambiente da lista em que o item entra, se a pessoa disse ou se é óbvio.' },
        criar_ambiente: { type: 'boolean', description: 'true só quando a pessoa pediu para criar um ambiente que ainda não existe.' },
        quantidade: { type: 'integer', description: 'De 1 a 999.' },
        preco_reais: { type: 'number', description: 'Preço em reais, se a pessoa disse. Ex.: 89.9' },
        situacao: { type: 'string', enum: STATUS_ENUM, description: 'Padrão: pesquisando.' }
      },
      required: ['nome'],
      additionalProperties: false
    }
  },
  {
    name: 'editar_item',
    description: 'Propõe mudar nome, preço ou quantidade de um item que já está na lista. Não salva: a pessoa confirma.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        item: itemParam,
        novo_nome: { type: 'string' },
        preco_reais: { type: 'number', description: 'Novo preço em reais.' },
        remover_preco: { type: 'boolean', description: 'true para deixar o item sem preço.' },
        quantidade: { type: 'integer', description: 'De 1 a 999.' }
      },
      required: ['item'],
      additionalProperties: false
    }
  },
  {
    name: 'mover_item',
    description: 'Propõe mudar um item de ambiente. Não salva: a pessoa confirma.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        item: itemParam,
        para_ambiente: { type: 'string', description: 'Ambiente de destino, que já existe na lista.' }
      },
      required: ['item', 'para_ambiente'],
      additionalProperties: false
    }
  },
  {
    name: 'marcar_situacao',
    description: 'Propõe mudar a situação de um item: comprado, recebido (presente), ja_tenho ou de volta para pesquisando. Não salva: a pessoa confirma.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        item: itemParam,
        situacao: { type: 'string', enum: STATUS_ENUM },
        preco_pago_reais: { type: 'number', description: 'Quanto a pessoa pagou, se disse.' }
      },
      required: ['item', 'situacao'],
      additionalProperties: false
    }
  }
];

/** Definições enviadas ao modelo. A ordem é fixa para o cache do prompt valer entre pedidos: leituras, depois escritas. */
export const NINO_TOOLS: Anthropic.Tool[] = [
  ...LIST_READ_TOOLS,
  HOME_TOOL,
  MISSING_TOOL,
  BUDGET_TOOL,
  PLAN_TOOL,
  MEASURES_TOOL,
  FIT_TOOL,
  ...ITEM_WRITE_TOOLS,
  CREATE_ROOM_TOOL,
  RENAME_ROOM_TOOL,
  NOTE_MEASURES_TOOL,
  MOVE_DATE_TOOL
];

export function isWriteTool(name: string): name is NinoWriteTool {
  return (NINO_WRITE_TOOLS as readonly string[]).includes(name);
}
export function isReadTool(name: string): name is NinoReadTool {
  return (NINO_READ_TOOLS as readonly string[]).includes(name);
}

function statusLabel(status: ItemStatus) {
  return ITEM_STATUS_META[status]?.label ?? status;
}

function itemLine(snapshot: NinoSnapshot, item: NinoItem) {
  const qty = item.quantity > 1 ? ` · ${item.quantity} un.` : '';
  return `- ${item.name} · ${categoryName(snapshot, item.categoryId)} · ${statusLabel(item.status)} · ${formatCents(item.priceCents)}${qty} · id ${item.id}`;
}

function runSearch(snapshot: NinoSnapshot, input: Record<string, unknown>) {
  const term = text(input, 'termo');
  const environment = text(input, 'ambiente');
  const wantedStatus = status(input, 'situacao');
  const category = environment ? findCategory(snapshot, environment) : undefined;
  if (environment && !category) return `Não há ambiente "${environment}". Ambientes: ${categoryList(snapshot)}.`;
  const folded = term ? foldText(term) : '';
  const found = snapshot.items.filter(item =>
    (!folded || foldText(item.name).includes(folded))
    && (!category || item.categoryId === category.id)
    && (!wantedStatus || item.status === wantedStatus));
  if (found.length === 0) return 'Nenhum item encontrado.';
  const shown = found.slice(0, 25).map(item => itemLine(snapshot, item));
  return `${found.length} item(ns):\n${shown.join('\n')}${found.length > 25 ? '\n(mostrando os 25 primeiros)' : ''}`;
}

function runSummary(snapshot: NinoSnapshot) {
  const lines = snapshot.categories.map(category => {
    const inside = snapshot.items.filter(item => item.categoryId === category.id);
    const done = inside.filter(item => item.status !== 'researching').length;
    return `- ${category.name}: ${inside.length} itens, ${done} resolvidos`;
  });
  const bought = snapshot.items.filter(item => item.status === 'bought').reduce((sum, item) => sum + (item.priceCents ?? 0), 0);
  const pending = snapshot.items.filter(item => item.status === 'researching');
  const planned = pending.reduce((sum, item) => sum + (item.priceCents ?? 0), 0);
  const unpriced = pending.filter(item => item.priceCents === null).length;
  return [
    `${snapshot.items.length} itens em ${snapshot.categories.length} ambientes.`,
    ...lines,
    `Já comprado: ${formatCents(bought)}.`,
    `Falta comprar: ${formatCents(planned)} em ${pending.length} itens${unpriced ? ` (${unpriced} ainda sem preço)` : ''}.`
  ].join('\n');
}

function limitWarning(snapshot: NinoSnapshot, categoryId: string | null) {
  const limit = snapshot.limits.itemsPerEnvironment;
  if (limit === null || !categoryId) return null;
  return itemsInCategory(snapshot, categoryId) >= limit
    ? `Este ambiente já tem ${limit} itens, o máximo do plano gratuito.`
    : null;
}

async function proposeCreate(snapshot: NinoSnapshot, input: Record<string, unknown>, assess: NinoAssessor): Promise<NinoProposal> {
  const name = text(input, 'nome');
  if (!name) throw new ToolInputError('"nome" é obrigatório.');
  const requested = text(input, 'ambiente', 60);
  const wantsNewCategory = input.criar_ambiente === true;
  const warnings: string[] = [];
  let lockedRoom = false;

  let category: NinoCategoryRef | null = null;
  let newCategoryName: string | undefined;
  let source: NinoCreateAction['categorySource'] = null;
  if (requested) {
    category = findCategory(snapshot, requested) ?? null;
    if (category) source = 'pedido';
    else if (wantsNewCategory) {
      newCategoryName = requested;
      source = 'pedido';
      const limit = snapshot.limits.environments;
      const free = snapshot.freeRoomSlots ?? (limit === null ? null : limit - snapshot.categories.length);
      if (limit !== null && free !== null && free <= 0) {
        warnings.push(`No plano gratuito, ${limit} cômodos ficam abertos para editar, e não há vaga livre para um novo.`);
        lockedRoom = true;
      }
    } else {
      throw new ToolInputError(`Não há ambiente "${requested}" na lista. Ambientes: ${categoryList(snapshot)}. Use um deles, ou pergunte se a pessoa quer criar esse ambiente.`);
    }
  }

  // O catálogo e o Jev também dizem se a pessoa já tem algo que faz o mesmo papel.
  const assessment = await assess(name, snapshot).catch((): NinoAssessment => ({ category: null, source: null, overlapsWith: null }));
  if (!category && !newCategoryName && assessment.category) {
    category = snapshot.categories.find(candidate => candidate.id === assessment.category!.id) ?? null;
    if (category) source = assessment.source;
  }

  const same = snapshot.items.find(item => foldText(item.name) === foldText(name));
  if (same) warnings.push(`Você já tem "${same.name}" em ${categoryName(snapshot, same.categoryId)}.`);
  else if (assessment.overlapsWith) warnings.push(`Parece com "${assessment.overlapsWith}", que já está na lista.`);
  if (category && isLocked(snapshot, category.id)) {
    warnings.push(LOCKED_ROOM_WARNING);
    lockedRoom = true;
  } else {
    const limit = limitWarning(snapshot, category?.id ?? null);
    if (limit) warnings.push(limit);
  }

  const itemStatus = status(input, 'situacao') ?? 'researching';
  const action: NinoAction = {
    type: 'create',
    name,
    category,
    ...(newCategoryName ? { newCategoryName } : {}),
    quantity: quantity(input, 'quantidade') ?? 1,
    priceCents: reaisToCents(input, 'preco_reais') ?? null,
    status: itemStatus,
    categorySource: source
  };
  const where = category?.name ?? newCategoryName;
  return {
    id: randomUUID(),
    tool: 'criar_item',
    action,
    summary: where ? `Adicionar ${name} em ${where}` : `Adicionar ${name}`,
    warnings,
    ...(lockedRoom ? { lockedRoom } : {}),
    // Para escolher, só os cômodos abertos.
    ...(category || newCategoryName ? {} : { categoryOptions: snapshot.categories.filter(option => !isLocked(snapshot, option.id)) })
  };
}

function proposeUpdate(snapshot: NinoSnapshot, input: Record<string, unknown>): NinoProposal {
  const item = findItem(snapshot, text(input, 'item') ?? '');
  const changes: { name?: string; priceCents?: number | null; quantity?: number } = {};
  const newName = text(input, 'novo_nome');
  if (newName && newName !== item.name) changes.name = newName;
  const price = reaisToCents(input, 'preco_reais');
  if (input.remover_preco === true) changes.priceCents = null;
  else if (price !== undefined && price !== item.priceCents) changes.priceCents = price;
  const qty = quantity(input, 'quantidade');
  if (qty !== undefined && qty !== item.quantity) changes.quantity = qty;
  if (Object.keys(changes).length === 0)
    throw new ToolInputError(`Nada muda em "${item.name}": ele já está assim. Diga isso à pessoa ou pergunte o que ela quer mudar.`);
  const parts = [
    changes.name ? `nome para ${changes.name}` : '',
    'priceCents' in changes ? (changes.priceCents === null ? 'sem preço' : `preço para ${formatCents(changes.priceCents!)}`) : '',
    changes.quantity ? `quantidade para ${changes.quantity}` : ''
  ].filter(Boolean);
  return {
    id: randomUUID(),
    tool: 'editar_item',
    action: { type: 'update', itemId: item.id, itemName: item.name, changes },
    summary: `Mudar ${item.name}: ${parts.join(', ')}`,
    warnings: [],
    ...lockedExtras(snapshot, item.categoryId)
  };
}

function proposeMove(snapshot: NinoSnapshot, input: Record<string, unknown>): NinoProposal {
  const item = findItem(snapshot, text(input, 'item') ?? '');
  const targetName = text(input, 'para_ambiente', 60) ?? '';
  const to = findCategory(snapshot, targetName);
  if (!to) throw new ToolInputError(`Não há ambiente "${targetName}". Ambientes: ${categoryList(snapshot)}.`);
  if (to.id === item.categoryId) throw new ToolInputError(`"${item.name}" já está em ${to.name}. Diga isso à pessoa.`);
  const from = snapshot.categories.find(category => category.id === item.categoryId) ?? { id: item.categoryId, name: 'sem ambiente' };
  const warning = limitWarning(snapshot, to.id);
  return {
    id: randomUUID(),
    tool: 'mover_item',
    action: { type: 'move', itemId: item.id, itemName: item.name, from, to },
    summary: `Mover ${item.name} de ${from.name} para ${to.name}`,
    warnings: warning ? [warning] : [],
    ...lockedExtras(snapshot, from.id, to.id)
  };
}

function proposeStatus(snapshot: NinoSnapshot, input: Record<string, unknown>): NinoProposal {
  const item = findItem(snapshot, text(input, 'item') ?? '');
  const next = status(input, 'situacao');
  if (!next) throw new ToolInputError('"situacao" é obrigatória.');
  const paid = reaisToCents(input, 'preco_pago_reais');
  if (next === item.status && paid === undefined) throw new ToolInputError(`"${item.name}" já está como ${statusLabel(next)}. Diga isso à pessoa.`);
  return {
    id: randomUUID(),
    tool: 'marcar_situacao',
    action: { type: 'status', itemId: item.id, itemName: item.name, status: next, ...(paid !== undefined ? { priceCents: paid } : {}) },
    summary: `Marcar ${item.name} como ${statusLabel(next).toLowerCase()}${paid !== undefined ? ` por ${formatCents(paid)}` : ''}`,
    warnings: [],
    ...lockedExtras(snapshot, item.categoryId)
  };
}

type ToolInput = Record<string, unknown>;

/**
 * Nomes novos escritos pelo modelo, antes de rodar a ferramenta: o laço confere no filtro de saída antes de
 * mandar qualquer coisa ao catálogo ou ao Jev. Exaustivo: ferramenta nova de escrita tem de dizer os seus.
 */
export const rawGeneratedNames: Record<NinoWriteTool, (input: ToolInput) => unknown[]> = {
  criar_item: input => [input.nome, input.criar_ambiente === true ? input.ambiente : undefined],
  editar_item: input => [input.novo_nome],
  mover_item: () => [],
  marcar_situacao: () => [],
  criar_ambiente: input => [input.nome],
  renomear_ambiente: input => [input.novo_nome],
  anotar_medidas: input => [input.espaco],
  definir_data_da_mudanca: () => []
};

/** Nomes novos que a proposta gravaria. Nomes que já existem não passam por aqui. */
export function generatedNames(action: NinoAction): string[] {
  switch (action.type) {
    case 'create': return [action.name, action.newCategoryName].filter((name): name is string => name !== undefined);
    case 'update': return action.changes.name === undefined ? [] : [action.changes.name];
    case 'create_room':
    case 'rename_room': return [action.name];
    case 'measure': return action.space && action.space.id === null ? [action.space.name] : [];
    case 'move':
    case 'status':
    case 'move_date': return [];
    default: {
      const unknown: never = action;
      throw new Error(`Ação desconhecida: ${JSON.stringify(unknown)}`);
    }
  }
}

/** Alvo das ações que só fazem sentido uma vez por pedido. Nulo: pode repetir. */
export function proposalKey(action: NinoAction): string | null {
  if (action.type === 'move_date') return 'move_date';
  if (action.type === 'create_room') return `create_room:${foldText(action.name)}`;
  if (action.type === 'rename_room') return `rename_room:${action.category.id}`;
  if (action.type === 'measure') {
    return action.item
      ? `measure:item:${action.item.id}`
      : `measure:space:${action.space?.id ?? `${action.category.id}:${action.space?.kind}:${foldText(action.space?.name ?? '')}`}`;
  }
  return null;
}

/** Ferramentas que precisam de dados além da lista. Sem eles, respondem "indisponível". */
function needData(data: NinoDataSource | undefined): NinoDataSource {
  if (!data) throw new ToolInputError('indisponível');
  return data;
}

/** Roda uma ferramenta pedida pelo modelo. Erro de entrada volta ao modelo como texto, para ele corrigir ou perguntar. */
export async function runNinoTool(
  name: string,
  rawInput: unknown,
  snapshot: NinoSnapshot,
  assess: NinoAssessor,
  data?: NinoDataSource
): Promise<ToolOutcome> {
  const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput as ToolInput : {};
  const result = (content: string): ToolOutcome => ({ kind: 'result', content });
  const proposal = (value: NinoProposal): ToolOutcome => ({ kind: 'proposal', proposal: value });
  try {
    switch (name) {
      case 'buscar_itens': return result(runSearch(snapshot, input));
      case 'resumo_da_lista': return result(runSummary(snapshot));
      case 'ver_perfil_da_casa': return result(await runHomeProfile(snapshot, needData(data)));
      case 'o_que_falta': return result(await runMissing(snapshot, input, needData(data)));
      case 'orcamento': return result(await runBudget(snapshot, input, needData(data)));
      case 'plano_de_compras': return result(await runPurchasePlan(snapshot, input, needData(data)));
      case 'ver_medidas': return result(await runMeasures(snapshot, input, needData(data)));
      case 'cabe_no_espaco': return result(await runFits(snapshot, input, needData(data)));
      case 'criar_item': return proposal(await proposeCreate(snapshot, input, assess));
      case 'editar_item': return proposal(proposeUpdate(snapshot, input));
      case 'mover_item': return proposal(proposeMove(snapshot, input));
      case 'marcar_situacao': return proposal(proposeStatus(snapshot, input));
      case 'criar_ambiente': return proposal(proposeCreateRoom(snapshot, input));
      case 'renomear_ambiente': return proposal(proposeRenameRoom(snapshot, input));
      case 'anotar_medidas': return proposal(await proposeMeasures(snapshot, input, needData(data)));
      case 'definir_data_da_mudanca': return proposal(await proposeMoveDate(snapshot, input, needData(data)));
      default: return { kind: 'error', content: `Ferramenta desconhecida: ${name}.` };
    }
  } catch (err) {
    if (err instanceof ToolInputError) return { kind: 'error', content: err.message };
    throw err;
  }
}
