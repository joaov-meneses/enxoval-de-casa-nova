import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/src/components/ui/button";
import { LoaderCircle, RefreshCw } from "@/src/components/icons";
import type {
  NinoAdminConversation,
  NinoAdminReport,
  NinoBlockReason,
  NinoRequestKind,
  NinoResult,
  NinoTopic,
} from "@/shared/nino";
import { fetchAdminNino } from "../api";
import "./adminNino.css";

const TOPIC_LABEL: Record<NinoTopic | "nao_classificado", string> = {
  cozinha: "Cozinha",
  banheiro: "Banheiro",
  quarto: "Quarto",
  sala: "Sala",
  lavanderia: "Lavanderia",
  area_externa: "Área externa",
  escritorio: "Escritório",
  casa_toda: "Casa toda",
  gastos_e_orcamento: "Gastos e orçamento",
  lista_em_geral: "Lista em geral",
  conversa: "Conversa",
  fora_do_assunto: "Fora do assunto",
  outro: "Outro",
  nao_classificado: "Sem classificação",
};

const KIND_LABEL: Record<NinoRequestKind | "nao_classificado", string> = {
  adicionar: "Adicionar",
  editar: "Editar",
  mover: "Mover",
  marcar_situacao: "Marcar situação",
  consultar_lista: "Consultar a lista",
  resumo_ou_gastos: "Resumo ou gastos",
  saudacao: "Saudação",
  apagar: "Apagar",
  outro: "Outro",
  nao_classificado: "Sem classificação",
};

const RESULT_LABEL: Record<NinoResult | "nao_classificado", string> = {
  proposta: "Proposta",
  resposta: "Resposta",
  recusa: "Recusa",
  reescrita: "Pediu para reescrever",
  erro: "Erro",
  nao_classificado: "Sem classificação",
};

const REASON_LABEL: Record<NinoBlockReason, string> = {
  manipulacao: "Tentativa de manipulação",
  dados_de_terceiros: "Dados de terceiros",
  internet_ou_links: "Internet ou links",
  banco_de_dados: "Banco de dados",
  apagar_itens: "Apagar itens",
  fora_do_escopo: "Fora do escopo",
  risco_a_vida: "Risco à vida",
  saida_insegura: "Resposta insegura",
  recusa_do_modelo: "Recusa do modelo",
  nao_classificado: "Sem classificação",
};

const PERIODS = [7, 30] as const;
const RATING_FILTERS = [
  { value: "", label: "Todas as notas" },
  { value: "up", label: "👍" },
  { value: "down", label: "👎" },
  { value: "none", label: "Sem nota" },
] as const;

type RatingFilter = (typeof RATING_FILTERS)[number]["value"];

const dayLabel = (day: string) => day.split("-").reverse().join("/");
const money = (value: number) => `US$ ${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
const seconds = (value: number | null) =>
  value === null ? "—" : `${(value / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;
const percent = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)}%` : "—");

/** Barras de uma série só: o nome e o número são texto; a barra só ajuda a comparar. */
function Bars({ title, entries }: { title: string; entries: { key: string; label: string; count: number }[] }) {
  const max = Math.max(...entries.map((entry) => entry.count), 1);
  return (
    <div className="admin-nino-bars">
      <h3>{title}</h3>
      {entries.length === 0 ? (
        <p className="admin-nino-note">Sem dados no período.</p>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={entry.key}>
              <span>{entry.label}</span>
              <strong>{entry.count}</strong>
              <i aria-hidden="true" style={{ width: `${(entry.count / max) * 100}%` }} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** O que as pessoas pedem ao Nino, sem saber quem são. */
export function AdminNino({ onError }: { onError: (err: unknown) => void }) {
  const [days, setDays] = useState<number>(30);
  const [topic, setTopic] = useState("");
  const [rating, setRating] = useState<RatingFilter>("");
  const [data, setData] = useState<NinoAdminReport | null>(null);
  const [conversations, setConversations] = useState<NinoAdminConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  // Só a resposta do pedido mais recente vale: trocar de filtro depressa não mistura listas.
  const latest = useRef(0);

  const load = useCallback(
    async (offset = 0) => {
      const request = (latest.current += 1);
      setLoading(true);
      setFailed(false);
      try {
        const report = await fetchAdminNino({ days, topic, rating: rating || undefined, offset });
        if (request !== latest.current) return;
        setData(report);
        setConversations((current) => (offset ? [...current, ...report.conversations] : report.conversations));
      } catch (err) {
        if (request !== latest.current) return;
        setFailed(true);
        onErrorRef.current(err);
      } finally {
        if (request === latest.current) setLoading(false);
      }
    },
    [days, topic, rating],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const fewPeople = new Set(data?.daily.filter((day) => day.fewPeople).map((day) => day.day));
  const totalTopics = data?.topics.reduce((sum, entry) => sum + entry.count, 0) ?? 0;
  const top = data?.topics.find((entry) => entry.key !== "nao_classificado");
  const rated = data ? data.totals.ratedUp + data.totals.ratedDown : 0;

  return (
    <section className="admin-users admin-nino" aria-labelledby="admin-nino-title" aria-busy={loading}>
      <div className="admin-users-heading">
        <h2 id="admin-nino-title">Nino: do que falam</h2>
        <div className="admin-nino-chips" role="group" aria-label="Período">
          {PERIODS.map((period) => (
            <button key={period} type="button" aria-pressed={days === period} onClick={() => setDays(period)}>
              {period} dias
            </button>
          ))}
          <Button variant="brand" size="brand" type="button" className="admin-nino-refresh" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} aria-hidden="true" /> Atualizar
          </Button>
        </div>
      </div>

      {!data ? (
        <p className="admin-nino-note" role="status">
          {failed ? (
            "Não deu para carregar o painel do Nino. Tente atualizar."
          ) : (
            <>
              <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> Carregando…
            </>
          )}
        </p>
      ) : (
        <>
          <p className="admin-nino-top">
            {top ? (
              <>
                Mais falado: <strong>{TOPIC_LABEL[top.key]}</strong> ({percent(top.count, totalTopics)})
              </>
            ) : (
              "Ainda não há temas neste período."
            )}
          </p>
          <dl className="admin-nino-stats">
            <div><dt>Pedidos</dt><dd>{data.totals.requests}</dd></div>
            <div><dt>Pessoas</dt><dd>{data.totals.people}</dd></div>
            <div><dt>Custo</dt><dd>{money(data.totals.costUsd)}</dd></div>
            <div><dt>Tempo (p95)</dt><dd>{seconds(data.totals.p95Ms)}</dd></div>
            <div>
              <dt>Falhas</dt>
              <dd>{percent(data.totals.failures, data.results.reduce((sum, entry) => sum + entry.count, 0))}</dd>
            </div>
            <div>
              <dt>Avaliações</dt>
              <dd>👍 {data.totals.ratedUp} · 👎 {data.totals.ratedDown}</dd>
              <dd className="admin-nino-note">{rated ? `${percent(data.totals.ratedUp, rated)} útil entre as avaliadas` : "Nenhuma avaliação"}</dd>
            </div>
          </dl>

          <div className="admin-nino-grid">
            <Bars title="Temas" entries={data.topics.map((entry) => ({ key: entry.key, label: TOPIC_LABEL[entry.key], count: entry.count }))} />
            <Bars title="Tipos de pedido" entries={data.kinds.map((entry) => ({ key: entry.key, label: KIND_LABEL[entry.key], count: entry.count }))} />
            <Bars title="Resultados" entries={data.results.map((entry) => ({ key: entry.key, label: RESULT_LABEL[entry.key], count: entry.count }))} />
            <Bars
              title="Motivos de bloqueio"
              entries={data.blockReasons.map((entry) => ({ key: entry.key, label: REASON_LABEL[entry.key as NinoBlockReason] ?? entry.key, count: entry.count }))}
            />
          </div>

          <h3>Por dia</h3>
          {data.daily.length === 0 ? (
            <p className="admin-nino-note">Nenhum pedido neste período.</p>
          ) : (
            <ul className="admin-nino-days">
              {data.daily.map((day) => (
                <li key={day.day}>
                  <strong>{dayLabel(day.day)}</strong>
                  <span>
                    {day.requests} pedidos · {day.people} pessoas · {money(day.costUsd)} · p95 {seconds(day.p95Ms)} · falhas: {day.failures}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="admin-nino-note">
            Confirmadas, canceladas e desfeitas ficam no PostHog (evento nino_action); o banco não guarda esse agregado.
          </p>

          <h3>Conversas sem identificação</h3>
          <div className="admin-nino-chips" role="group" aria-label="Filtrar por tema">
            <button type="button" aria-pressed={topic === ""} onClick={() => setTopic("")}>
              Todos os temas
            </button>
            {data.topics.map((entry) => (
              <button key={entry.key} type="button" aria-pressed={topic === entry.key} onClick={() => setTopic(entry.key)}>
                {TOPIC_LABEL[entry.key]}
              </button>
            ))}
          </div>
          <div className="admin-nino-chips" role="group" aria-label="Filtrar por nota">
            {RATING_FILTERS.map((filter) => (
              <button
                key={filter.label}
                type="button"
                aria-pressed={rating === filter.value}
                aria-label={filter.value === "up" ? "Só úteis" : filter.value === "down" ? "Só as que não ajudaram" : undefined}
                onClick={() => setRating(filter.value)}
              >
                {filter.label}
              </button>
            ))}
          </div>
          {conversations.length === 0 ? (
            <p className="admin-nino-note">
              Nenhuma conversa para mostrar. O texto só é guardado de quem aceita o aviso no Nino.
            </p>
          ) : (
            <ul className="admin-nino-conversations">
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <p className="admin-nino-meta">
                    {dayLabel(conversation.day)} · {conversation.mode === "chat" ? "Conversa" : "Pedido rápido"} ·{" "}
                    {TOPIC_LABEL[conversation.topic ?? "nao_classificado"]} · {RESULT_LABEL[conversation.result]}
                    {conversation.rating ? ` · ${conversation.rating === "up" ? "👍" : "👎"}` : ""}
                  </p>
                  {conversation.message === null && conversation.reply === null ? (
                    <p className="admin-nino-note">Texto não guardado.</p>
                  ) : (
                    <>
                      <p><strong>Pedido:</strong> {conversation.message}</p>
                      <p><strong>Nino:</strong> {conversation.reply}</p>
                    </>
                  )}
                  {fewPeople.has(conversation.day) && (
                    <p className="admin-nino-warning">Poucas pessoas neste dia: o texto pode identificar quem escreveu.</p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {conversations.length < data.conversationsTotal && (
            <Button
              variant="brand"
              size="brand"
              type="button"
              className="admin-nino-more"
              disabled={loading}
              onClick={() => void load(conversations.length)}
            >
              Carregar mais
            </Button>
          )}
        </>
      )}
    </section>
  );
}
