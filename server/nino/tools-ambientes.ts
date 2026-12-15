// Ambientes e data da mudança: só propõem. A gravação é pelas rotas de sempre, que seguem valendo (vagas do plano,
// cômodo trancado, data só de quem é dono).
import { randomUUID } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { foldText } from '../../src/catalog/normalize.ts';
import { normalizeEnvironmentName } from '../../src/data.ts';
import { HANDOVER_MAX_MONTHS } from '../../src/planning/handover.ts';
import { addMonths, isIsoDate } from '../../src/planning/installments.ts';
import type { NinoProposal } from '../../shared/nino.ts';
import type { NinoDataSource } from './data.ts';
import {
  lockedExtras,
  longDate,
  requireCategory,
  text,
  ToolInputError,
  type NinoSnapshot
} from './tool-input.ts';
import { cleanUserText, CONTEXT_NAME_MAX } from './user-text.ts';

export const CREATE_ROOM_TOOL: Anthropic.Tool = {
  name: 'criar_ambiente',
  description: 'Propõe um ambiente novo, sem item. Não salva: a pessoa confirma. Só quando ela pedir para criar o ambiente.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: { nome: { type: 'string', description: `Nome do ambiente, com até ${CONTEXT_NAME_MAX} caracteres. Ex.: "Varanda".` } },
    required: ['nome'],
    additionalProperties: false
  }
};

export const RENAME_ROOM_TOOL: Anthropic.Tool = {
  name: 'renomear_ambiente',
  description: 'Propõe mudar o nome de um ambiente que já existe. Não salva: a pessoa confirma.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      ambiente: { type: 'string', description: 'Nome atual do ambiente.' },
      novo_nome: { type: 'string', description: `Nome novo, com até ${CONTEXT_NAME_MAX} caracteres.` }
    },
    required: ['ambiente', 'novo_nome'],
    additionalProperties: false
  }
};

export const MOVE_DATE_TOOL: Anthropic.Tool = {
  name: 'definir_data_da_mudanca',
  description: 'Propõe definir ou mudar a data da mudança. Não salva: a pessoa confirma. Só o dono do enxoval pode.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: { data: { type: 'string', description: 'A data no formato AAAA-MM-DD.' } },
    required: ['data'],
    additionalProperties: false
  }
};

/** Datas passadas aceitas: quem já se mudou também registra a data. */
const MAX_PAST_DAYS = 365;

function roomName(input: Record<string, unknown>, key: string) {
  const raw = text(input, key, CONTEXT_NAME_MAX);
  const name = raw ? cleanUserText(normalizeEnvironmentName(raw), CONTEXT_NAME_MAX) : '';
  if (!name || name === '(sem nome)') throw new ToolInputError(`"${key}" é obrigatório.`);
  return name;
}

export function proposeCreateRoom(snapshot: NinoSnapshot, input: Record<string, unknown>): NinoProposal {
  const name = roomName(input, 'nome');
  const existing = snapshot.categories.find(category => foldText(category.name) === foldText(name));
  if (existing) throw new ToolInputError(`Já existe o ambiente "${existing.name}". Use-o e diga isso à pessoa.`);
  const warnings: string[] = [];
  let lockedRoom = false;
  const limit = snapshot.limits.environments;
  const free = snapshot.freeRoomSlots ?? (limit === null ? null : limit - snapshot.categories.length);
  if (limit !== null && free !== null && free <= 0) {
    warnings.push(`No plano gratuito, ${limit} cômodos ficam abertos para editar, e não há vaga livre para um novo.`);
    lockedRoom = true;
  }
  return {
    id: randomUUID(),
    tool: 'criar_ambiente',
    action: { type: 'create_room', name },
    summary: `Criar o ambiente ${name}`,
    warnings,
    ...(lockedRoom ? { lockedRoom } : {})
  };
}

export function proposeRenameRoom(snapshot: NinoSnapshot, input: Record<string, unknown>): NinoProposal {
  const current = text(input, 'ambiente', 60);
  if (!current) throw new ToolInputError('"ambiente" é obrigatório.');
  const category = requireCategory(snapshot, current);
  const name = roomName(input, 'novo_nome');
  if (name === category.name) throw new ToolInputError(`O ambiente já se chama "${name}". Diga isso à pessoa.`);
  const other = snapshot.categories.find(candidate => candidate.id !== category.id && foldText(candidate.name) === foldText(name));
  if (other) throw new ToolInputError(`Já existe o ambiente "${other.name}". Peça outro nome.`);
  return {
    id: randomUUID(),
    tool: 'renomear_ambiente',
    action: { type: 'rename_room', category: { id: category.id, name: category.name }, name },
    summary: `Renomear ${category.name} para ${name}`,
    warnings: [],
    ...lockedExtras(snapshot, category.id)
  };
}

export async function proposeMoveDate(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource): Promise<NinoProposal> {
  // O PATCH do enxoval já recusa: aqui é para não mostrar um cartão que falharia.
  if (snapshot.role !== 'owner') throw new ToolInputError('Só quem é dono do enxoval muda a data da mudança; diga isso à pessoa.');
  const date = text(input, 'data');
  if (!isIsoDate(date)) throw new ToolInputError('"data" precisa ser uma data que existe, no formato AAAA-MM-DD.');
  const oldest = new Date(Date.parse(`${data.today}T12:00:00Z`) - MAX_PAST_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (date < oldest || date > addMonths(data.today, HANDOVER_MAX_MONTHS))
    throw new ToolInputError(`A data precisa ficar entre ${longDate(oldest)} e ${longDate(addMonths(data.today, HANDOVER_MAX_MONTHS))}. Confirme com a pessoa.`);
  const { moveDate } = await data.planning();
  if (date === moveDate) throw new ToolInputError(`A data da mudança já é ${longDate(date)}. Diga isso à pessoa.`);
  return {
    id: randomUUID(),
    tool: 'definir_data_da_mudanca',
    action: { type: 'move_date', date, previous: moveDate },
    summary: `Mudar a data da mudança para ${longDate(date)}`,
    warnings: date < data.today ? ['Essa data já passou.'] : []
  };
}
