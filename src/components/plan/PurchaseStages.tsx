// Etapas de compra: os períodos em torno da mudança (lista) e, em cada um, os itens com a semana de compra.
import { useId, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  Clock3,
  Plus,
  Sparkles,
} from "@/src/components/icons";
import { Badge } from "@/src/components/ui/badge";
import { Button } from "@/src/components/ui/button";
import {
  VERDICT_LABEL,
  weekRange,
  type Period,
  type PeriodSummary,
  type PlannedItem,
  type PurchasePlan,
  type Verdict,
} from "../../planning/purchasePlan";
import { formatMonth } from "../../planning/installments";
import type { RegionalSuggestion } from "../../planning/regional";
import { ROOM_CATEGORY_NAME } from "../../planning/regional";
import type { Band } from "../../planning/spending";
import { weekOptions } from "../../planning/weekOptions";
import type { PlanPeriodId } from "../../../shared/planRoute";
import { ITEM_STATUS_META, netPriceCents } from "../../itemStatus";
import type { EnxovalItem } from "../../types";
import { PriceOpportunityNote } from "../PriceOpportunityNote";
import { purchaseDateLabel, PurchaseTimingButton } from "../PurchaseTiming";
import { Select } from "../Select";
import { PlanLink, PlanScreen, PlanSheet, type PlanNavigate } from "./PlanScreen";

const wholeReais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const dayMonth = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short" });
const money = (cents: number) => wholeReais.format(cents / 100);
const range = (band: Band) => (band.maxCents === 0 ? "—" : `${money(band.minCents)} a ${money(band.maxCents)}`);

function periodDates(moveDate: string, period: Period) {
  if (period.id === "before") return `Até ${dayMonth.format(weekRange(moveDate, -1).end)}`;
  if (period.id === "later") return `A partir de ${dayMonth.format(weekRange(moveDate, period.fromWeek).start)}`;
  const start = weekRange(moveDate, period.fromWeek).start;
  const end = weekRange(moveDate, period.toWeek).end;
  return `${dayMonth.format(start)} a ${dayMonth.format(end)}`;
}

const VERDICT_ICON: Record<Verdict, typeof Check> = {
  empty: CircleDashed,
  no_prices: CircleDashed,
  below: ArrowDown,
  within: CircleCheck,
  above: ArrowUp,
};

const VERDICT_HELP: Record<Verdict, string> = {
  empty: "Nenhum item deste período custa dinheiro.",
  no_prices: "Informe o preço dos itens para comparar com a faixa esperada.",
  below: "Os itens com preço custam menos do que a faixa esperada para o seu perfil.",
  within: "Os itens com preço estão dentro da faixa esperada para o seu perfil.",
  above: "Os itens com preço custam mais do que a faixa esperada para o seu perfil.",
};

function Meter({ band, planned, spent }: { band: Band; planned: number; spent: number }) {
  const scale = Math.max(band.maxCents, planned, spent, 1) * 1.08;
  const at = (cents: number) => `${Math.min(100, (cents / scale) * 100)}%`;
  return (
    <div
      className="pp-meter"
      role="img"
      aria-label={`Faixa de referência ${range(band)}. Previsto ${money(planned)}. Já gasto ${money(spent)}.`}
    >
      <span className="pp-meter-band" style={{ left: at(band.minCents), width: `${((band.maxCents - band.minCents) / scale) * 100}%` }} />
      <span className="pp-meter-spent" style={{ width: at(spent) }} />
      {planned > 0 && <span className="pp-meter-planned" style={{ left: at(planned) }} />}
    </div>
  );
}

function PlanRow({ entry, moveDate, busy, onPickWeek }: {
  entry: PlannedItem<EnxovalItem>;
  moveDate: string | null;
  busy: boolean;
  onPickWeek: (id: string, week: number | null) => void;
}) {
  const { item, placement, band, bandSource, overdue } = entry;
  const realBand = bandSource === "real";
  const priceRange = item.catalog?.priceRange;
  const estimateSource = priceRange
    ? `${priceRange.samples} ${priceRange.source === "serpapi" ? "lojas pesquisadas" : "clientes"}${priceRange.samples < 5 ? " — amostra inicial" : ""}`
    : "preços observados";
  const manual = placement.source === "manual";
  const options = useMemo(
    () => weekOptions({ moveDate, week: placement.week, manual }),
    [manual, moveDate, placement.week],
  );
  const price = netPriceCents(item);
  const done = !entry.pending;

  return (
    <li className={`pp-row${done ? " is-done" : ""}`}>
      <div className="pp-row-main">
        <strong className="pp-row-name">{item.name}</strong>
        <span className="pp-row-meta">
          {done && <> · {ITEM_STATUS_META[item.status].label}</>}
          {overdue && <b className="pp-late"> · Semana sugerida já passou</b>}
        </span>
        <span className="pp-row-reason">
          {manual ? (
            <>
              <Check size={14} aria-hidden="true" /> Semana escolhida por você
            </>
          ) : (
            placement.reason
          )}
        </span>
        <PurchaseTimingButton item={item} />
        <PriceOpportunityNote item={item} />
      </div>
      <div className="pp-row-price">
        {price > 0 ? (
          <>
            <strong>{money(price)}</strong>
            {realBand && price > band.maxCents && (
              <span className="pp-row-above" title={`Faixa nacional estimada de ${money(band.minCents)} a ${money(band.maxCents)} no seu perfil de gasto. Base: ${estimateSource}.`}>
                acima do comum
              </span>
            )}
          </>
        ) : (
          <div
            className="pp-price-estimate"
            title={realBand ? `Faixa nacional estimada no seu perfil de gasto. Base: ${estimateSource}.` : "Faixa esperada para o seu perfil de gasto"}
          >
            <span className="pp-price-label">{realBand ? "Estimativa nacional" : "Faixa estimada"}</span>
            <span className="pp-price-range"><span>{money(band.minCents)}</span><span className="pp-price-to">a</span><span>{money(band.maxCents)}</span></span>
          </div>
        )}
      </div>
      <div className="pp-row-week">
        <span className="pp-hint">{purchaseDateLabel(placement.week, moveDate)}</span>
        <Select
          ariaLabel={`Semana de compra de ${item.name}`}
          value={manual ? String(placement.week) : "auto"}
          options={options}
          disabled={busy}
          onChange={(value) => onPickWeek(item.id, value === "auto" ? null : Number(value))}
        />
      </div>
    </li>
  );
}

const pendingLabel = (count: number) => (count === 0 ? "Nada na fila" : `${count} ${count === 1 ? "item a resolver" : "itens a resolver"}`);

function PeriodBadges({ summary, showBand }: { summary: PeriodSummary<EnxovalItem>; showBand: boolean }) {
  const verdict = showBand ? summary.verdict : "empty";
  const VerdictIcon = VERDICT_ICON[verdict];
  if (!summary.completed && summary.overdueCount === 0 && verdict === "empty") return null;
  return (
    <span className="pp-badges">
      {summary.completed && (
        <Badge asChild variant="outline">
          <span className="pp-badge is-done"><Check size={14} aria-hidden="true" /> Concluído</span>
        </Badge>
      )}
      {summary.overdueCount > 0 && (
        <Badge asChild variant="outline">
          <span className="pp-badge is-late"><Clock3 size={14} aria-hidden="true" /> {summary.overdueCount} para reagendar</span>
        </Badge>
      )}
      {verdict !== "empty" && (
        <Badge asChild variant="outline">
          <span className={`pp-badge pp-verdict is-${verdict}`}>
            <VerdictIcon size={14} aria-hidden="true" />
            {VERDICT_LABEL[verdict]}
          </span>
        </Badge>
      )}
    </span>
  );
}

export function StagesScreen({ plan, items, moveDate, showBand, place, hasState, hasCity, suggestions, addingName, focusTitle, error, onAddSuggestion, onNavigate, onBack }: {
  plan: PurchasePlan<EnxovalItem>;
  items: EnxovalItem[];
  moveDate: string | null;
  /** A faixa de referência só aparece depois de "Ver referência", para não ancorar o orçamento. */
  showBand: boolean;
  place: string;
  hasState: boolean;
  hasCity: boolean;
  suggestions: RegionalSuggestion[];
  addingName: string | null;
  focusTitle: boolean;
  error: string;
  onAddSuggestion: (name: string, room: keyof typeof ROOM_CATEGORY_NAME) => void;
  onNavigate: PlanNavigate;
  onBack: () => void;
}) {
  const [sheet, setSheet] = useState<"suggestions" | "how" | null>(null);
  const populated = plan.periods.filter((period) => period.entries.length > 0);
  const suggestionTitle = `${suggestions.length} ${suggestions.length === 1 ? "sugestão" : "sugestões"} para quem mora em ${place}`;

  return (
    <PlanScreen title="Etapas até a casa pronta" backLabel="Dinheiro" onBack={onBack} focusTitle={focusTitle} error={error}>
      <p className="plan-sub">
        Cada item tem uma semana de compra, contada a partir da mudança. Sugerimos uma semana pela necessidade e pelo
        prazo de entrega, e você pode trocar a que quiser.
      </p>

      {plan.budgetConflicts.length > 0 && (
        <section className="pp-card purchase-budget-alert" aria-label="Conflitos do planejamento">
          <h3><AlertCircle size={16} aria-hidden="true" /> Compras que precisam da sua decisão</h3>
          <p className="pp-hint">Mantivemos os prazos essenciais e as semanas escolhidas por você. Revise valores, parcelas ou prioridades para caber no orçamento.</p>
          <ul>
            {plan.budgetConflicts.map((conflict) => (
              <li key={conflict.month}>
                <strong>{formatMonth(conflict.month)}: {money(conflict.excessCents)} acima do orçamento</strong>
                <span>{conflict.itemIds.map((id) => items.find((item) => item.id === id)?.name).filter(Boolean).join(", ")}</span>
              </li>
            ))}
          </ul>
          <p className="pp-hint">Itens sem preço usam uma estimativa. Ajuste cada compra nas etapas abaixo.</p>
        </section>
      )}

      {populated.length === 0 ? (
        <p className="pp-empty">Quando houver itens no enxoval, eles aparecem aqui, organizados por período.</p>
      ) : (
        <ol className="plan-periods">
          {populated.map((summary, index) => {
            const pending = summary.entries.filter((entry) => entry.pending).length;
            return (
              <li key={summary.period.id}>
                <Button
                  variant="brand"
                  size="brand"
                  type="button"
                  className={`plan-link pp-period${summary.current ? " is-current" : ""}`}
                  onClick={() => onNavigate({ name: "stage", periodId: summary.period.id })}
                >
                  <span className={`pp-step${summary.completed ? " is-done" : ""}`} aria-hidden="true">
                    {summary.completed ? <Check size={16} strokeWidth={2.6} /> : index + 1}
                  </span>
                  <span className="plan-link-text">
                    <strong className="pp-period-name">
                      {summary.period.label}
                      {summary.current && <em className="pp-now">Você está aqui</em>}
                    </strong>
                    <span className="pp-period-sub">
                      {moveDate ? periodDates(moveDate, summary.period) : summary.period.hint} · {pendingLabel(pending)}
                    </span>
                    {showBand && summary.verdict !== "empty" && <span className="pp-period-band">Faixa esperada: {range(summary.band)}</span>}
                    <PeriodBadges summary={summary} showBand={showBand} />
                  </span>
                  <ChevronRight size={18} aria-hidden="true" className="plan-link-chevron" />
                </Button>
              </li>
            );
          })}
        </ol>
      )}

      <div className="plan-list">
        {hasState && suggestions.length > 0 && (
          <PlanLink icon={<Sparkles size={20} />} label={suggestionTitle} onClick={() => setSheet("suggestions")} />
        )}
        <PlanLink icon={<CircleHelp size={20} />} label="Como a semana é sugerida?" onClick={() => setSheet("how")} />
      </div>

      <PlanSheet title={suggestionTitle} open={sheet === "suggestions" && suggestions.length > 0} onClose={() => setSheet(null)}>
        <p className="pp-hint">
          Itens que o catálogo recomenda pelo lugar, e que ainda não estão na sua lista.
          {!hasCity && " Escolha a cidade em Minha mudança para ver também as sugestões por clima local."}
        </p>
        {error && <p className="pp-error" role="alert">{error}</p>}
        <ul className="pp-suggest-list">
          {suggestions.map((suggestion) => (
            <li key={suggestion.name}>
              <div>
                <strong>{suggestion.name}</strong>
                <span>
                  {ROOM_CATEGORY_NAME[suggestion.room]}
                  {suggestion.note && <> · {suggestion.note}</>}
                </span>
              </div>
              <Button variant="brand" size="brand" type="button" className="button button-outline button-small"
                disabled={addingName !== null} onClick={() => onAddSuggestion(suggestion.name, suggestion.room)}>
                <Plus size={14} aria-hidden="true" />
                {addingName === suggestion.name ? "Adicionando…" : "Adicionar"}
              </Button>
            </li>
          ))}
        </ul>
      </PlanSheet>

      <PlanSheet title="Como a semana é sugerida?" open={sheet === "how"} onClose={() => setSheet(null)}>
        <ul className="plan-checklist">
          <li><b>Necessidade:</b> usamos o catálogo e, quando disponível e com confiança suficiente, a avaliação automática de urgência do item.</li>
          <li><b>Antecedência:</b> descontamos da data de uso o tempo de pesquisa, entrega, montagem e instalação. Você pode ajustar os prazos de cada item; as estimativas ficam identificadas.</li>
          <li><b>O que você já tem:</b> itens conquistados não entram nas compras pendentes. Uma solução temporária permite adiar a substituição. Dependências ajudam a confirmar medidas e compatibilidade antes de comprar.</li>
          <li><b>Orçamento:</b> distribuímos opcionais considerando compras à vista e parcelas. Essenciais e datas manuais são preservados; se não couberem, mostramos o conflito para você decidir. Sem data ou orçamento, usamos a distribuição de referência.</li>
          <li>Escolher uma semana à mão vale mais que a sugestão e não é mexida quando você compra ou informa preços.</li>
          <li><b>Preços:</b> destacamos valores abaixo da mediana recente de itens comparáveis. Isso ajuda a avaliar uma oportunidade atual, sem prever promoções futuras.</li>
        </ul>
      </PlanSheet>
    </PlanScreen>
  );
}

export function StageScreen({ periodId, plan, moveDate, showBand, busyId, focusTitle, error, onPickWeek, onBack }: {
  periodId: PlanPeriodId;
  plan: PurchasePlan<EnxovalItem>;
  moveDate: string | null;
  showBand: boolean;
  busyId: string | null;
  focusTitle: boolean;
  error: string;
  onPickWeek: (id: string, week: number | null) => void;
  onBack: () => void;
}) {
  const baseId = useId();
  const summary = plan.periods.find((entry) => entry.period.id === periodId)!;
  // Só o que ainda falta resolver é listado: comprados, ganhos e "já tenho" ficam de fora (mas contam nos números).
  const entries = summary.entries.filter((entry) => entry.pending);
  const groups = new Map<string, { name: string; entries: typeof entries }>();
  for (const entry of entries) {
    const group = groups.get(entry.item.categoryId);
    if (group) group.entries.push(entry);
    else groups.set(entry.item.categoryId, { name: entry.item.category, entries: [entry] });
  }
  const verdict = showBand ? summary.verdict : "empty";

  return (
    <PlanScreen title={summary.period.label} backLabel="Etapas de compra" onBack={onBack} focusTitle={focusTitle} error={error}>
      <p className="plan-sub">
        {moveDate ? periodDates(moveDate, summary.period) : summary.period.hint} · {pendingLabel(entries.length)}
      </p>
      <PeriodBadges summary={summary} showBand={showBand} />

      {summary.verdict !== "empty" && (
        <div className="pp-figures">
          <dl>
            {showBand && (
              <div>
                <dt>Faixa esperada</dt>
                <dd>{range(summary.band)}</dd>
              </div>
            )}
            <div>
              <dt>Você planejou</dt>
              <dd>{summary.plannedCents > 0 ? money(summary.plannedCents) : "—"}</dd>
            </div>
            <div>
              <dt>Já investimos</dt>
              <dd>
                {money(summary.spentCents)}
                {showBand && summary.reached && <small><Check size={14} aria-hidden="true" /> chegou à faixa</small>}
              </dd>
            </div>
          </dl>
          {showBand && <Meter band={summary.band} planned={summary.plannedCents} spent={summary.spentCents} />}
          <p className="pp-figures-note">
            {showBand && VERDICT_HELP[verdict]}
            {showBand && summary.unpricedCount > 0 && verdict !== "no_prices" && (
              <> {summary.unpricedCount} {summary.unpricedCount === 1 ? "item sem preço fica" : "itens sem preço ficam"} fora da comparação.</>
            )}
            {summary.doneCount > 0 && (
              <> {summary.doneCount} {summary.doneCount === 1 ? "item já resolvido não aparece" : "itens já resolvidos não aparecem"} na lista.</>
            )}
          </p>
        </div>
      )}

      {entries.length === 0 ? (
        <p className="pp-empty">Nada na fila neste período.</p>
      ) : (
        [...groups].map(([id, group]) => (
          <section key={id} className="pp-room-group" aria-labelledby={`${baseId}-${id}`}>
            <h3 id={`${baseId}-${id}`} className="pp-room-name">{group.name}</h3>
            <ul className="pp-rows">
              {group.entries.map((entry) => (
                <PlanRow key={entry.item.id} entry={entry} moveDate={moveDate} busy={busyId === entry.item.id} onPickWeek={onPickWeek} />
              ))}
            </ul>
          </section>
        ))
      )}
    </PlanScreen>
  );
}
