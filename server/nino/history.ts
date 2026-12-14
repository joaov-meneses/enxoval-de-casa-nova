// Histórico da conversa com o Nino, guardado no servidor por pessoa e enxoval. O navegador não manda histórico:
// assim ninguém forja uma fala do Nino. Fica no Redis (quando há REDIS_URL) e na memória do processo, por pouco tempo,
// e nunca vai para o banco nem para o log.
import { NINO_MAX_HISTORY, type NinoHistoryTurn } from '../../shared/nino.ts';
import { isSharedCacheConfigured, sharedGetStrict, sharedSet } from '../cache/shared.ts';
import { getLogger } from '../logger.ts';

/** Fixo no código: a política de privacidade cita este prazo. */
export const NINO_HISTORY_TTL_S = 30 * 60;
const MEMORY_MAX = 500;
const TURN_MAX_LENGTH = 1000;

const memory = new Map<string, { expires: number; value: string }>();

export function historyKey(userId: string, enxovalId: string) {
  return `nino:history:${userId}:${enxovalId}`;
}

function purgeExpired(now: number) {
  for (const [key, entry] of memory) if (entry.expires <= now) memory.delete(key);
}

// Apaga da memória o que venceu mesmo sem ninguém usar o Nino.
setInterval(() => purgeExpired(Date.now()), 60_000).unref();

function cleanTurns(value: unknown): NinoHistoryTurn[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): NinoHistoryTurn[] => {
    if (!entry || typeof entry !== 'object') return [];
    const { role, text } = entry as Record<string, unknown>;
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string') return [];
    const trimmed = text.trim().slice(0, TURN_MAX_LENGTH);
    return trimmed ? [{ role, text: trimmed }] : [];
  }).slice(-NINO_MAX_HISTORY);
}

export async function loadNinoHistory(userId: string, enxovalId: string): Promise<NinoHistoryTurn[]> {
  const key = historyKey(userId, enxovalId);
  purgeExpired(Date.now());
  const stored = isSharedCacheConfigured() ? await sharedGetStrict(key) : memory.get(key)?.value;
  if (!stored) return [];
  try {
    return cleanTurns(JSON.parse(stored));
  } catch (err) {
    getLogger().warn({ event: 'nino.history.invalid', bytes: stored.length, err }, 'Invalid Nino history.');
    return [];
  }
}

export async function saveNinoHistory(userId: string, enxovalId: string, turns: NinoHistoryTurn[]) {
  const key = historyKey(userId, enxovalId);
  const value = JSON.stringify(cleanTurns(turns));
  if (isSharedCacheConfigured()) {
    if (!await sharedSet(key, value, NINO_HISTORY_TTL_S)) throw new Error('Não foi possível guardar o histórico do Nino.');
    return;
  }
  const now = Date.now();
  purgeExpired(now);
  memory.delete(key);
  if (memory.size >= MEMORY_MAX) memory.delete(memory.keys().next().value as string);
  memory.set(key, { expires: now + NINO_HISTORY_TTL_S * 1000, value });
}

export function ninoHistoryMemorySizeForTests() {
  return memory.size;
}

export function resetNinoHistoryForTests() {
  memory.clear();
}
