// Minha mudança: chaves, data, cidade, perfil de gasto e o caminho para o Meu condomínio.
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Building2, ChevronRight } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { cityById, TRAIT_COPY } from "../../onboarding/regions";
import { stateInfo } from "../../onboarding/plan";
import { longMonth } from "../../planning/handover";
import { SPENDING_TIER_INFO, type Band, type SpendingTier } from "../../planning/spending";
import type { EnxovalSummary } from "../../types";
import { DatePicker } from "../DatePicker";
import type { PlanningUpdates } from "../PurchasePlan";
import { KeysDateDialog } from "./HandoverDialogs";
import { PlaceFields, TierChoices } from "./MoveFields";
import { PlanScreen, PlanSheet } from "./PlanScreen";
import type { Handover } from "./useHandover";

const wholeReais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const range = (band: Band) =>
  band.maxCents === 0 ? "—" : `${wholeReais.format(band.minCents / 100)} a ${wholeReais.format(band.maxCents / 100)}`;

/** Linha com valor: abre a folha quando dá para alterar; senão, só mostra. */
function Row({ label, value, detail, onClick }: { label: string; value: string; detail?: string; onClick?: () => void }) {
  const content: ReactNode = (
    <span className="plan-link-text">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <span>{detail}</span>}
    </span>
  );
  return onClick ? (
    <Button variant="brand" size="brand" type="button" className="plan-link" onClick={onClick}>
      {content}
      <ChevronRight size={18} aria-hidden="true" className="plan-link-chevron" />
    </Button>
  ) : (
    <div className="plan-link is-static">{content}</div>
  );
}

export function MyMove({ enxoval, canEdit, totals, handover, saving, focusTitle, error, onSave, onUpdateEnxoval, onOpenCondo, onBack }: {
  enxoval: EnxovalSummary;
  canEdit: boolean;
  totals: Record<SpendingTier, Band>;
  handover: Handover;
  saving: boolean;
  focusTitle: boolean;
  error: string;
  /** Salva mostrando o erro no topo da tela. */
  onSave: (updates: PlanningUpdates) => Promise<void>;
  /** Salva lançando o erro, para a folha mostrá-lo. */
  onUpdateEnxoval: (updates: PlanningUpdates) => Promise<void>;
  onOpenCondo: () => void;
  onBack: () => void;
}) {
  const [sheet, setSheet] = useState<"keys" | "place" | "tier" | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheetError, setSheetError] = useState("");
  const [uf, setUf] = useState("");
  const [city, setCity] = useState("");
  const [tier, setTier] = useState<SpendingTier>(enxoval.spendingTier);
  const dateLabel = useId();
  const dateValue = useId();
  const { state } = handover;

  const chosenCity = cityById(enxoval.city);
  const place = enxoval.state
    ? chosenCity ? `${chosenCity.name}, ${enxoval.state}` : stateInfo(enxoval.state).name
    : "Escolha o estado";
  const cityTraits = chosenCity && chosenCity.traits.length > 0
    ? `${chosenCity.name}: ${chosenCity.traits.map((trait) => TRAIT_COPY[trait]).join("; ")}.`
    : undefined;
  const tierDetail = `${SPENDING_TIER_INFO[enxoval.spendingTier].detail} Faixa do enxoval: ${range(totals[enxoval.spendingTier])}.`;
  const keys = !state
    ? "Carregando…"
    : state.keysExpectedOn
      ? `${longMonth(state.keysExpectedOn.slice(0, 7))}${state.offPlan ? " · na planta" : ""}`
      : "Ainda sem previsão";

  function open(next: "place" | "tier") {
    setSheetError("");
    setUf(enxoval.state ?? "");
    setCity(enxoval.city ?? "");
    setTier(enxoval.spendingTier);
    setSheet(next);
  }

  async function submit(event: FormEvent, updates: PlanningUpdates) {
    event.preventDefault();
    setBusy(true);
    setSheetError("");
    try {
      await onUpdateEnxoval(updates);
      setSheet(null);
    } catch (err) {
      setSheetError(err instanceof Error ? err.message : "Não foi possível salvar a alteração.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PlanScreen title="Minha mudança" backLabel="Planejamento" onBack={onBack} focusTitle={focusTitle} error={error}>
      {!canEdit && <p className="plan-sub">Só quem criou o enxoval altera a data, o lugar e o perfil de gasto.</p>}
      <div className="plan-list plan-move">
        <Row label="Previsão das chaves" value={keys} onClick={state?.canEditDate ? () => setSheet("keys") : undefined} />
        <div className="plan-date">
          <span id={dateLabel}>Data da mudança</span>
          <DatePicker
            id={dateValue}
            value={enxoval.moveDate}
            onChange={(moveDate) => void onSave({ moveDate })}
            disabled={!canEdit || saving}
            placeholder="Ainda não sei"
            ariaLabelledBy={`${dateLabel} ${dateValue}`}
          />
          {!enxoval.moveDate && <small>Sem a data, mostramos as semanas, mas não os dias de cada uma.</small>}
        </div>
        <Row label="Cidade" value={place} detail={cityTraits} onClick={canEdit ? () => open("place") : undefined} />
        <Row label="Perfil de gasto" value={SPENDING_TIER_INFO[enxoval.spendingTier].label} detail={tierDetail} onClick={canEdit ? () => open("tier") : undefined} />
      </div>

      <section className="plan-card">
        <h3><Building2 size={18} aria-hidden="true" /> Meu condomínio</h3>
        <p>Indicações de serviços e compras em grupo com os vizinhos.</p>
        <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={onOpenCondo}>
          Abrir o condomínio
        </Button>
      </section>

      {state && (
        <KeysDateDialog isOpen={sheet === "keys"} state={state} moveDate={enxoval.moveDate} onClose={() => setSheet(null)} onSave={handover.saveKeys} />
      )}
      <PlanSheet title="Cidade" open={sheet === "place"} onClose={() => setSheet(null)} busy={busy}>
        <form className="plan-form" onSubmit={(event) => void submit(event, { state: uf, city: city || null })}>
          <PlaceFields uf={uf} city={city} disabled={busy} onState={(value) => { setUf(value); setCity(""); }} onCity={setCity} />
          {sheetError && <p className="pp-error" role="alert">{sheetError}</p>}
          <Button variant="brand" size="brand" type="submit" className="button button-dark" disabled={busy || !uf}>
            {busy ? "Salvando…" : "Salvar local"}
          </Button>
        </form>
      </PlanSheet>
      <PlanSheet title="Perfil de gasto" open={sheet === "tier"} onClose={() => setSheet(null)} busy={busy}>
        <form className="plan-form" onSubmit={(event) => void submit(event, { spendingTier: tier })}>
          <p className="pp-hint">
            Define a faixa de referência de cada item e de cada período. São valores de referência para orientar, não
            preços de loja: o preço de cada item é sempre o que você informa.
          </p>
          <TierChoices value={tier} disabled={busy} onChange={setTier} />
          <p className="pp-hint">{SPENDING_TIER_INFO[tier].detail} Faixa do enxoval: {range(totals[tier])}.</p>
          {sheetError && <p className="pp-error" role="alert">{sheetError}</p>}
          <Button variant="brand" size="brand" type="submit" className="button button-dark" disabled={busy}>
            {busy ? "Salvando…" : "Salvar perfil"}
          </Button>
        </form>
      </PlanSheet>
    </PlanScreen>
  );
}
