import type { Pool } from 'pg';

/**
 * `nino_usage_daily`: uso por pessoa e por dia (pedidos para o limite do plano, tokens e custo). Sem texto.
 * `nino_turn_metrics` e `nino_conversations` (fase 2) não têm chave nenhuma em comum com a primeira nem entre si:
 * sem pessoa, sem enxoval, sem IP, sem sessão e sem hora. A primeira guarda números por pedido; a segunda, os rótulos,
 * o texto mascarado (só com o aviso aceito) e a nota.
 */
export async function migrateNino(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS nino_usage_daily (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day date NOT NULL,
      requests integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
      input_tokens bigint NOT NULL DEFAULT 0,
      output_tokens bigint NOT NULL DEFAULT 0,
      cache_read_tokens bigint NOT NULL DEFAULT 0,
      cache_write_tokens bigint NOT NULL DEFAULT 0,
      cost_micros bigint NOT NULL DEFAULT 0,
      proposals integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, day)
    );
    CREATE INDEX IF NOT EXISTS nino_usage_daily_day_idx ON nino_usage_daily(day);

    CREATE TABLE IF NOT EXISTS nino_turn_metrics (
      id uuid PRIMARY KEY,
      day date NOT NULL,
      mode text NOT NULL,
      result text NOT NULL,
      block_reason text,
      latency_ms integer NOT NULL CHECK (latency_ms >= 0),
      cost_micros integer NOT NULL DEFAULT 0,
      prompt_version text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS nino_turn_metrics_day_idx ON nino_turn_metrics(day);

    CREATE TABLE IF NOT EXISTS nino_conversations (
      id uuid PRIMARY KEY,
      day date NOT NULL,
      mode text NOT NULL,
      result text NOT NULL,
      topic text,
      request_kind text,
      block_reason text,
      prompt_version text NOT NULL,
      notice_version text,
      message_masked text CHECK (char_length(message_masked) <= 600),
      reply_masked text CHECK (char_length(reply_masked) <= 2000),
      latency_bucket_ms integer,
      cost_bucket_micros integer,
      rating smallint CHECK (rating IN (-1, 1)),
      CONSTRAINT nino_conversations_text_needs_notice
        CHECK ((message_masked IS NULL AND reply_masked IS NULL) OR notice_version IS NOT NULL),
      CONSTRAINT nino_conversations_no_text_on_risk
        CHECK (block_reason IS DISTINCT FROM 'risco_a_vida' OR (message_masked IS NULL AND reply_masked IS NULL))
    );
    CREATE INDEX IF NOT EXISTS nino_conversations_day_topic_idx ON nino_conversations(day, topic);
  `);
}
