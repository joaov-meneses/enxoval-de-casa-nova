import { getPool } from '../database.ts';
import { logger } from '../logger.ts';
import { registerJob, trackJob } from '../jobMonitor.ts';
import { pruneNinoConversations } from '../nino/conversations.ts';

const CLEANUP_INTERVAL_MS = 6 * 60 * 60_000;

/** Apaga as conversas do Nino depois de 30 dias (e as métricas antigas). Várias instâncias podem rodar sem problema. */
export function startNinoConversationRetention() {
  registerJob('nino_conversation_retention', CLEANUP_INTERVAL_MS);
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const deleted = await trackJob('nino_conversation_retention', () => pruneNinoConversations(getPool()));
      logger.info({ event: 'nino.conversations.pruned', ...deleted }, 'Conversas expiradas do Nino removidas.');
    } catch (err) {
      logger.error({ event: 'nino.conversations.retention_failed', err }, 'Falha ao remover conversas expiradas do Nino.');
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), CLEANUP_INTERVAL_MS);
  timer.unref();
  return timer;
}
