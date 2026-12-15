// Medidas: ler o que está anotado, dizer se um item cabe (a mesma regra de shared/fit.ts que o app usa) e propor uma
// anotação. A proposta leva as medidas finais; quem grava é o app, pelas rotas do "Cabe no meu apê".
import { randomUUID } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { foldText } from '../../src/catalog/normalize.ts';
import {
  assessItemFit,
  DIMENSIONS,
  dimensionKey,
  fitInSpace,
  formatDimensions,
  hasAnyDimension,
  isSpaceKind,
  isValidCm,
  MAX_CM,
  MAX_SPACE_NAME_LENGTH,
  MAX_SPACES_PER_ROOM,
  MIN_CM,
  roundCm,
  SPACE_KIND_LABEL,
  SPACE_KINDS,
  type Dimension,
  type Dimensions,
  type FitVerdict,
  type RoomSpace,
  type SpaceKind
} from '../../shared/fit.ts';
import type { NinoCategoryRef, NinoMeasureAction, NinoProposal } from '../../shared/nino.ts';
import type { NinoDataSource } from './data.ts';
import {
  categoryName,
  findItem,
  isLocked,
  LOCKED_READ_NOTE,
  lockedExtras,
  requireCategory,
  resultLines,
  shownName,
  text,
  ToolInputError,
  type NinoSnapshot
} from './tool-input.ts';
import { cleanUserText } from './user-text.ts';

export const MEASURES_TOOL: Anthropic.Tool = {
  name: 'ver_medidas',
  description: 'Medidas anotadas: cômodo, nichos, portas e itens medidos, de um ambiente ou da casa toda.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: { ambiente: { type: 'string', description: 'Nome do ambiente. Sem ele, a casa toda.' } },
    additionalProperties: false
  }
};

export const FIT_TOOL: Anthropic.Tool = {
  name: 'cabe_no_espaco',
  description: 'Diz se um item da lista cabe no lugar dele e passa pelas portas do ambiente, pelas medidas anotadas.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      item: { type: 'string', description: 'Nome do item como está na lista.' },
      espaco: { type: 'string', description: 'Nome de um espaço anotado no ambiente do item, se a pessoa citou um.' }
    },
    required: ['item'],
    additionalProperties: false
  }
};

const nullable = (type: 'string' | 'number', description: string) => ({ type: [type, 'null'], description });
const CM = `Em centímetros, de ${MIN_CM} a ${MAX_CM}. null se a pessoa não disse.`;

export const NOTE_MEASURES_TOOL: Anthropic.Tool = {
  name: 'anotar_medidas',
  description: 'Propõe anotar medidas de um espaço (ambiente com tipo ou espaco) ou de um item (item). Um alvo só. Não salva: a pessoa confirma. Campo que não vale vai null.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      ambiente: nullable('string', 'Ambiente do espaço. null quando o alvo é um item.'),
      espaco: nullable('string', 'Nome do espaço, como "Nicho da geladeira".'),
      tipo: nullable('string', `Tipo do espaço: ${SPACE_KINDS.join(', ')}.`),
      item: nullable('string', 'Item da lista, quando as medidas são dele.'),
      largura_cm: nullable('number', CM),
      altura_cm: nullable('number', CM),
      profundidade_cm: nullable('number', `${CM} No cômodo inteiro, é o comprimento.`)
    },
    required: ['ambiente', 'espaco', 'tipo', 'item', 'largura_cm', 'altura_cm', 'profundidade_cm'],
    additionalProperties: false
  }
};

const VERDICT_TEXT: Record<FitVerdict, string> = {
  fits: 'Cabe',
  tight: 'Fica justo',
  doesnt_fit: 'Não cabe',
  unknown: 'Não dá para saber'
};

const NO_ITEM_MEASURES = 'sem medidas do item; anote pela ficha do item ou peça para anotar';

function spaceLine(space: RoomSpace) {
  return `${SPACE_KIND_LABEL[space.kind]} "${shownName(space.name)}": ${formatDimensions(space)}`;
}

export async function runMeasures(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource) {
  const wanted = text(input, 'ambiente', 60);
  const room = wanted ? requireCategory(snapshot, wanted) : undefined;
  const fit = await data.fit();
  const measured = new Map(fit.measurements.map(measurement => [measurement.itemId, measurement]));
  const lines: string[] = [];
  for (const category of room ? [room] : snapshot.categories) {
    const spaces = fit.spaces.filter(space => space.categoryId === category.id);
    const items = snapshot.items.filter(item => item.categoryId === category.id && measured.has(item.id));
    if (!spaces.length && !items.length) continue;
    lines.push(`${shownName(category.name)}${isLocked(snapshot, category.id) ? ` ${LOCKED_READ_NOTE}` : ''}:`);
    for (const space of spaces) lines.push(`- ${spaceLine(space)}`);
    for (const item of items) lines.push(`- Item ${shownName(item.name)}: ${formatDimensions(measured.get(item.id)!)}`);
  }
  if (!lines.length) return room ? `Nada medido em ${shownName(room.name)}.` : 'Nada medido ainda.';
  return resultLines(['Medidas em largura × altura × profundidade:', ...lines]);
}

export async function runFits(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource) {
  const item = findItem(snapshot, text(input, 'item') ?? '');
  const spaceName = text(input, 'espaco', MAX_SPACE_NAME_LENGTH);
  const fit = await data.fit();
  const measurement = fit.measurements.find(entry => entry.itemId === item.id);
  if (!measurement || !hasAnyDimension(measurement)) return `${shownName(item.name)}: ${NO_ITEM_MEASURES}.`;
  const spaces = fit.spaces.filter(space => space.categoryId === item.categoryId);
  const header = `${shownName(item.name)} (${formatDimensions(measurement)}), em ${shownName(categoryName(snapshot, item.categoryId))}.`;
  if (spaceName) {
    const space = findSpace(spaces, spaceName);
    if (!space) {
      throw new ToolInputError(spaces.length
        ? `Não há o espaço "${spaceName}" neste ambiente. Espaços: ${spaces.map(candidate => shownName(candidate.name)).join(', ')}.`
        : 'Este ambiente ainda não tem espaço medido.');
    }
    const result = fitInSpace(measurement, space, item.name);
    return resultLines([header, `${spaceLine(space)}: ${VERDICT_TEXT[result.verdict]}.`, ...result.messages]);
  }
  const assessment = assessItemFit({ name: item.name, dimensions: measurement, spaceId: measurement.spaceId }, spaces);
  if (!assessment) return resultLines([header, 'Não há espaço medido neste ambiente para comparar.']);
  return resultLines([
    header,
    `Resultado: ${VERDICT_TEXT[assessment.verdict]}.`,
    ...[assessment.place, ...assessment.doors].flatMap(result =>
      result ? [`${SPACE_KIND_LABEL[result.kind]} "${shownName(result.spaceName)}": ${result.messages.join(' ')}`] : [])
  ]);
}

/** Espaço pelo nome, sem acento nem maiúsculas. */
function findSpace(spaces: RoomSpace[], name: string) {
  const wanted = foldText(name);
  const matches = spaces.filter(space => foldText(shownName(space.name)) === wanted);
  if (matches.length > 1) throw new ToolInputError('Há mais de um espaço com esse nome. Pergunte à pessoa qual deles.');
  return matches[0];
}

const DIMENSION_INPUT: Record<Dimension, string> = { width: 'largura_cm', height: 'altura_cm', depth: 'profundidade_cm' };

function givenDimensions(input: Record<string, unknown>): Partial<Dimensions> {
  const given: Partial<Dimensions> = {};
  for (const dimension of DIMENSIONS) {
    const key = DIMENSION_INPUT[dimension];
    const value = input[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || !isValidCm(roundCm(value)))
      throw new ToolInputError(`"${key}" precisa ser um número em centímetros de ${MIN_CM} a ${MAX_CM}.`);
    given[dimensionKey(dimension)] = roundCm(value);
  }
  if (!hasAnyDimension(given)) throw new ToolInputError('Diga pelo menos uma medida. Pergunte à pessoa.');
  return given;
}

function merge(current: Partial<Dimensions> | undefined, given: Partial<Dimensions>): Dimensions {
  return {
    widthCm: given.widthCm ?? current?.widthCm ?? null,
    heightCm: given.heightCm ?? current?.heightCm ?? null,
    depthCm: given.depthCm ?? current?.depthCm ?? null
  };
}

function measureProposal(
  snapshot: NinoSnapshot,
  action: NinoMeasureAction,
  label: string
): NinoProposal {
  return {
    id: randomUUID(),
    tool: 'anotar_medidas',
    action,
    summary: `Anotar medidas de ${label}: ${formatDimensions(action.dimensions)}`,
    warnings: [],
    ...lockedExtras(snapshot, action.category.id)
  };
}

export async function proposeMeasures(snapshot: NinoSnapshot, input: Record<string, unknown>, data: NinoDataSource): Promise<NinoProposal> {
  const itemName = text(input, 'item');
  const roomName = text(input, 'ambiente', 60);
  const spaceName = text(input, 'espaco', MAX_SPACE_NAME_LENGTH);
  const rawKind = text(input, 'tipo')?.toLowerCase();
  if (rawKind && !isSpaceKind(rawKind)) throw new ToolInputError(`"tipo" precisa ser um destes: ${SPACE_KINDS.join(', ')}.`);
  const kind = rawKind as SpaceKind | undefined;
  if (itemName && (spaceName || kind)) throw new ToolInputError('Um alvo só: as medidas são do item ou do espaço? Pergunte à pessoa.');
  if (!itemName && (!roomName || (!spaceName && !kind)))
    throw new ToolInputError('Falta dizer o que foi medido: o item, ou o ambiente e o espaço (cômodo, nicho ou porta). Pergunte à pessoa.');
  const given = givenDimensions(input);
  const fit = await data.fit();

  if (itemName) {
    const item = findItem(snapshot, itemName);
    const category: NinoCategoryRef = { id: item.categoryId, name: categoryName(snapshot, item.categoryId) };
    const dimensions = merge(fit.measurements.find(entry => entry.itemId === item.id), given);
    return measureProposal(snapshot, {
      type: 'measure', target: 'item', category, space: null, item: { id: item.id, name: item.name }, dimensions
    }, item.name);
  }

  const category = requireCategory(snapshot, roomName!);
  const spaces = fit.spaces.filter(space => space.categoryId === category.id);
  // O cômodo inteiro é um só: medir de novo atualiza o que existe, seja qual for o nome.
  const current = (spaceName ? findSpace(spaces, spaceName) : undefined)
    ?? (kind === 'comodo' ? spaces.find(space => space.kind === 'comodo') : undefined);
  if (current && kind && current.kind !== kind)
    throw new ToolInputError(`O espaço "${shownName(current.name)}" é do tipo ${SPACE_KIND_LABEL[current.kind]}. Pergunte à pessoa o que ela mediu.`);
  const finalKind = current?.kind ?? kind;
  if (!finalKind) throw new ToolInputError('Falta o tipo do espaço: cômodo, nicho ou porta. Pergunte à pessoa.');
  const name = current?.name ?? (spaceName ? cleanUserText(spaceName, MAX_SPACE_NAME_LENGTH) : SPACE_KIND_LABEL[finalKind]);
  const same = current ?? findSpace(spaces, name);
  if (!current && same) throw new ToolInputError(`Já há um espaço "${shownName(name)}" neste ambiente. Peça outro nome.`);
  if (!current && spaces.length >= MAX_SPACES_PER_ROOM)
    throw new ToolInputError(`Cada ambiente guarda até ${MAX_SPACES_PER_ROOM} espaços medidos.`);
  const dimensions = merge(current, given);
  if (finalKind === 'porta') {
    dimensions.depthCm = null;
    if (dimensions.widthCm === null || dimensions.heightCm === null)
      throw new ToolInputError('Para a porta, preciso da largura e da altura da passagem. Pergunte à pessoa.');
  }
  return measureProposal(snapshot, {
    type: 'measure', target: 'space', category, space: { id: current?.id ?? null, kind: finalKind, name }, item: null, dimensions
  }, `${name} (${category.name})`);
}
