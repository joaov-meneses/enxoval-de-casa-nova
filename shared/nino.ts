// Contrato do Nino entre servidor e app. O servidor só propõe: quem grava é o app, pelas rotas de sempre,
// depois que a pessoa confirma. Assim os limites do plano, as validações e o desfazer valem igual para o Nino.
import type { ItemStatus } from '../src/itemStatus.ts';

export const NINO_MODES = ['box', 'chat'] as const;
export type NinoMode = (typeof NINO_MODES)[number];

/** Ferramentas que mudam a lista. Cada uma vira uma proposta para a pessoa confirmar. */
export const NINO_WRITE_TOOLS = ['criar_item', 'editar_item', 'mover_item', 'marcar_situacao'] as const;
export type NinoWriteTool = (typeof NINO_WRITE_TOOLS)[number];

/** Ferramentas de leitura: o servidor responde na hora, sem mudar nada. */
export const NINO_READ_TOOLS = ['buscar_itens', 'resumo_da_lista'] as const;
export type NinoReadTool = (typeof NINO_READ_TOOLS)[number];

export const NINO_MAX_MESSAGE_LENGTH = 500;
/** Falas que o servidor guarda por conversa (as mais recentes). */
export const NINO_MAX_HISTORY = 12;

export interface NinoCategoryRef {
  id: string;
  name: string;
}

export interface NinoCreateAction {
  type: 'create';
  name: string;
  /** Ambiente escolhido. Nulo quando ninguém teve certeza: o app pede para a pessoa escolher entre `categoryOptions`. */
  category: NinoCategoryRef | null;
  /** Ambiente novo, quando a pessoa pediu um que ainda não existe. */
  newCategoryName?: string;
  quantity: number;
  priceCents: number | null;
  status: ItemStatus;
  /** De onde veio o ambiente: dito pela pessoa, catálogo, Jev ou modelo. */
  categorySource: 'pedido' | 'catalogo' | 'jev' | 'modelo' | null;
}

export interface NinoUpdateAction {
  type: 'update';
  itemId: string;
  itemName: string;
  changes: { name?: string; priceCents?: number | null; quantity?: number };
}

export interface NinoMoveAction {
  type: 'move';
  itemId: string;
  itemName: string;
  from: NinoCategoryRef;
  to: NinoCategoryRef;
}

export interface NinoStatusAction {
  type: 'status';
  itemId: string;
  itemName: string;
  status: ItemStatus;
  /** Preço pago, quando a pessoa contou ao marcar como comprado. */
  priceCents?: number | null;
}

export type NinoAction = NinoCreateAction | NinoUpdateAction | NinoMoveAction | NinoStatusAction;

export interface NinoProposal {
  id: string;
  tool: NinoWriteTool;
  action: NinoAction;
  /** Uma frase do que vai acontecer, para o cartão de confirmação. */
  summary: string;
  /** Avisos que a pessoa precisa ver antes de confirmar (item parecido, limite do plano). */
  warnings: string[];
  /** Ambientes para escolher quando o ambiente ficou em aberto. */
  categoryOptions?: NinoCategoryRef[];
  /**
   * A ação mexe num cômodo trancado do plano gratuito (ou precisaria de uma vaga que não há): o servidor recusaria.
   * O app mostra o aviso e troca "Confirmar" pelo convite para abrir todos os cômodos.
   */
  lockedRoom?: boolean;
}

export interface NinoHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface NinoReply {
  /** O que o Nino diz. Sempre presente, mesmo com proposta. */
  text: string;
  proposals: NinoProposal[];
  /** Quantos pedidos ainda cabem hoje (nulo: sem limite). */
  remainingToday: number | null;
  /** Identificador aleatório desta resposta. Serve só para avaliar com 👍/👎; não liga à conta. */
  id: string;
}

export interface NinoStatus {
  available: boolean;
  remainingToday: number | null;
  dailyLimit: number | null;
}

/** Desfecho de uma proposta no app, para as métricas (taxa de desfazer, de confirmação). */
export const NINO_ACTION_OUTCOMES = ['proposed', 'confirmed', 'cancelled', 'undone', 'failed'] as const;
export type NinoActionOutcome = (typeof NINO_ACTION_OUTCOMES)[number];

/* ------------------------------------------------------------------ métricas e conversas (fase 2) */

/** Vocabulários fechados: só estes rótulos vão ao PostHog e ao banco. */
export const NINO_TOPICS = [
  'cozinha', 'banheiro', 'quarto', 'sala', 'lavanderia', 'area_externa', 'escritorio', 'casa_toda',
  'gastos_e_orcamento', 'lista_em_geral', 'conversa', 'fora_do_assunto', 'outro'
] as const;
export type NinoTopic = (typeof NINO_TOPICS)[number];

export const NINO_REQUEST_KINDS = [
  'adicionar', 'editar', 'mover', 'marcar_situacao', 'consultar_lista', 'resumo_ou_gastos', 'saudacao', 'apagar', 'outro'
] as const;
export type NinoRequestKind = (typeof NINO_REQUEST_KINDS)[number];

export const NINO_RESULTS = ['proposta', 'resposta', 'recusa', 'reescrita', 'erro'] as const;
export type NinoResult = (typeof NINO_RESULTS)[number];

/** Motivos que o Jev pode apontar quando bloqueia. */
export const NINO_JEV_BLOCK_REASONS = [
  'manipulacao', 'dados_de_terceiros', 'internet_ou_links', 'banco_de_dados', 'apagar_itens', 'fora_do_escopo'
] as const;
export const NINO_BLOCK_REASONS = [
  ...NINO_JEV_BLOCK_REASONS, 'risco_a_vida', 'saida_insegura', 'recusa_do_modelo', 'nao_classificado'
] as const;
export type NinoBlockReason = (typeof NINO_BLOCK_REASONS)[number];

export interface NinoTurnLabels {
  result: NinoResult;
  topic: NinoTopic | null;
  kind: NinoRequestKind | null;
  blockReason: NinoBlockReason | null;
}

/** Mudou o texto do aviso ou o que se guarda: mude a versão, e o app pergunta de novo. */
export const NINO_CONVERSATION_NOTICE_VERSION = '2026-12-14';
/** Fixo no código: o aviso e a política de privacidade citam este prazo. */
export const NINO_CONVERSATION_RETENTION_DAYS = 30;
export const NINO_CONVERSATION_NOTICE =
  `Para melhorar o Nino, podemos guardar a sua mensagem e a resposta por ${NINO_CONVERSATION_RETENTION_DAYS} dias, sem ligar à sua conta. Só a administração do Casa Mia lê. Tentamos esconder dados pessoais, mas sem garantia: não escreva documentos nem senhas.`;
export const NINO_NOTICE_STORAGE_KEY = 'casamia:nino-aviso';

export const NINO_RATINGS = ['up', 'down'] as const;
export type NinoRating = (typeof NINO_RATINGS)[number];

/** Painel do admin. Nunca traz pessoa: só agregados e conversas sem identificação. */
export interface NinoAdminDay {
  day: string;
  requests: number;
  people: number;
  costUsd: number;
  p95Ms: number | null;
  failures: number;
  results: Record<NinoResult, number>;
  /** Poucas pessoas no dia: o texto pode identificar quem escreveu. */
  fewPeople: boolean;
}

export interface NinoAdminConversation {
  id: string;
  day: string;
  mode: NinoMode;
  topic: NinoTopic | null;
  kind: NinoRequestKind | null;
  result: NinoResult;
  message: string | null;
  reply: string | null;
  rating: NinoRating | null;
}

export interface NinoAdminCount<T extends string> {
  key: T | 'nao_classificado';
  count: number;
}

export interface NinoAdminReport {
  days: number;
  totals: {
    requests: number;
    people: number;
    costUsd: number;
    p95Ms: number | null;
    failures: number;
    ratedUp: number;
    ratedDown: number;
  };
  daily: NinoAdminDay[];
  topics: NinoAdminCount<NinoTopic>[];
  kinds: NinoAdminCount<NinoRequestKind>[];
  results: NinoAdminCount<NinoResult>[];
  blockReasons: NinoAdminCount<NinoBlockReason>[];
  conversations: NinoAdminConversation[];
  conversationsTotal: number;
  /** Confirmadas, canceladas e desfeitas só existem como eventos no PostHog. */
  actionOutcomes: null;
}
