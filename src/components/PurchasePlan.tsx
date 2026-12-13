// Planejamento: o início mostra o próximo passo; o resto fica em subtelas com URL própria (ver `shared/planRoute.ts`).
// Este arquivo guarda o que é comum a todas (plano de compras, "Até a chave", salvamentos) e escolhe a tela.
import { useEffect, useMemo, useRef, useState } from "react";
import { planSegments, type PlanScreen } from "../../shared/planRoute";
import { openRoomMeasures } from "../fit/store";
import { cityById } from "../onboarding/regions";
import { stateInfo } from "../onboarding/plan";
import { buildPurchasePlan, roomOfCategory, tierTotals } from "../planning/purchasePlan";
import { regionalSuggestions, ROOM_CATEGORY_NAME } from "../planning/regional";
import type { SpendingTier } from "../planning/spending";
import type { EnxovalCategory, EnxovalItem, EnxovalSummary } from "../types";
import { HandoverAll } from "./HandoverPlan";
import { PurchaseTimingProvider, type TimingUpdates } from "./PurchaseTiming";
import { KeysSetupFlow } from "./plan/KeysSetupFlow";
import { MoneyScreen } from "./plan/MoneyScreen";
import { MonthPurchases } from "./plan/MonthPurchases";
import { MyMove } from "./plan/MyMove";
import { PlanHome } from "./plan/PlanHome";
import type { PlanNavigate } from "./plan/PlanScreen";
import { StageScreen, StagesScreen } from "./plan/PurchaseStages";
import { RoomsScreen } from "./plan/RoomsScreen";
import { StepDetail } from "./plan/StepDetail";
import { useHandover } from "./plan/useHandover";

export interface PlanningUpdates {
  moveDate?: string | null;
  spendingTier?: SpendingTier;
  state?: string | null;
  city?: string | null;
  monthlyBudgetCents?: number | null;
}

interface PurchasePlanViewProps {
  enxoval: EnxovalSummary;
  items: EnxovalItem[];
  categories: EnxovalCategory[];
  /** Só quem é dono do enxoval altera data, lugar e perfil de gasto. */
  canEdit: boolean;
  onUpdateEnxoval: (updates: PlanningUpdates) => Promise<void>;
  onUpdateItem: (id: string, updates: TimingUpdates) => Promise<void>;
  onAddItem: (
    name: string,
    categoryId?: string,
    categoryName?: string,
  ) => Promise<void>;
  screen: PlanScreen;
  onNavigate: PlanNavigate;
  onBack: () => void;
  onOpenCondo: () => void;
  onAddRoom: () => void;
  showToast: (text: string, undo?: () => Promise<void> | void) => void;
}

export function PurchasePlanView({
  enxoval,
  items,
  categories,
  canEdit,
  onUpdateEnxoval,
  onUpdateItem,
  onAddItem,
  screen,
  onNavigate,
  onBack,
  onOpenCondo,
  onAddRoom,
  showToast,
}: PurchasePlanViewProps) {
  const [error, setError] = useState("");
  const [bandOpen, setBandOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [addingName, setAddingName] = useState<string | null>(null);
  // Uma busca só, dividida entre as subtelas: assim "Desfazer" e recarga não se atropelam.
  const handover = useHandover(enxoval, items);

  const path = planSegments(screen).join("/");
  // O título só recebe o foco depois da primeira troca de tela.
  const firstPath = useRef(path);
  const navigated = useRef(false);
  if (path !== firstPath.current) navigated.current = true;
  const focusTitle = navigated.current;
  useEffect(() => {
    setError("");
    handover.clearError();
  }, [path]);

  const plan = useMemo(
    () =>
      buildPurchasePlan(items, {
        tier: enxoval.spendingTier,
        moveDate: enxoval.moveDate,
        monthlyBudgetCents: enxoval.monthlyBudgetCents,
      }),
    [items, enxoval.spendingTier, enxoval.moveDate, enxoval.monthlyBudgetCents],
  );
  const totals = useMemo(() => tierTotals(items), [items]);
  const suggestions = useMemo(
    () =>
      regionalSuggestions({
        uf: enxoval.state,
        city: enxoval.city,
        existingNames: items.map((item) => item.name),
      }),
    [enxoval.state, enxoval.city, items],
  );

  const city = cityById(enxoval.city);
  const placeName = city?.name ?? (enxoval.state ? stateInfo(enxoval.state).name : "");

  async function saveEnxoval(updates: PlanningUpdates) {
    setSaving(true);
    setError("");
    try {
      await onUpdateEnxoval(updates);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Não foi possível salvar a alteração.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function pickWeek(id: string, week: number | null) {
    setBusyItemId(id);
    setError("");
    try {
      await onUpdateItem(id, { buyWeek: week });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Não foi possível salvar a semana.",
      );
    } finally {
      setBusyItemId(null);
    }
  }

  async function addSuggestion(name: string, room: keyof typeof ROOM_CATEGORY_NAME) {
    const existing =
      categories.find((category) => roomOfCategory(category.name) === room) ??
      (room === "quarto"
        ? categories.find((category) => /sala e quarto/i.test(category.name))
        : undefined);
    setAddingName(name);
    setError("");
    try {
      await onAddItem(
        name,
        existing?.id,
        existing ? undefined : ROOM_CATEGORY_NAME[room],
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Não foi possível adicionar o item.",
      );
    } finally {
      setAddingName(null);
    }
  }

  /** Etapa "medir o apê": abre as medidas da sala (ou do primeiro cômodo aberto). */
  function measure() {
    const open = categories.filter((category) => !category.locked);
    const target =
      open.find((category) => /sala/i.test(category.name)) ?? open[0] ?? categories[0];
    if (target) openRoomMeasures(target.id, "handover");
  }

  function renderScreen() {
    switch (screen.name) {
      case "home":
        return (
          <PlanHome
            enxoval={enxoval}
            items={items}
            categories={categories}
            plan={plan}
            handover={handover}
            focusTitle={focusTitle}
            error={error}
            onNavigate={onNavigate}
            onMeasure={measure}
            showToast={showToast}
          />
        );
      case "setup":
        return (
          <KeysSetupFlow
            enxoval={enxoval}
            canEdit={canEdit}
            handover={handover}
            focusTitle={focusTitle}
            onUpdateEnxoval={onUpdateEnxoval}
            onBack={onBack}
          />
        );
      case "move":
        return (
          <MyMove
            enxoval={enxoval}
            canEdit={canEdit}
            totals={totals}
            handover={handover}
            saving={saving}
            focusTitle={focusTitle}
            error={error || handover.loadError}
            onSave={saveEnxoval}
            onUpdateEnxoval={onUpdateEnxoval}
            onOpenCondo={onOpenCondo}
            onBack={onBack}
          />
        );
      case "money":
        return (
          <MoneyScreen
            enxoval={enxoval}
            items={items}
            plan={plan}
            canEdit={canEdit}
            bandOpen={bandOpen}
            focusTitle={focusTitle}
            error={error}
            onRevealBand={() => setBandOpen(true)}
            onSaveBudget={(cents) => onUpdateEnxoval({ monthlyBudgetCents: cents })}
            onNavigate={onNavigate}
            onBack={onBack}
          />
        );
      case "month":
        return (
          <MonthPurchases
            month={screen.month}
            items={items}
            plan={plan}
            moveDate={enxoval.moveDate}
            focusTitle={focusTitle}
            onNavigate={onNavigate}
            onBack={onBack}
          />
        );
      case "stages":
        return (
          <StagesScreen
            plan={plan}
            items={items}
            moveDate={enxoval.moveDate}
            showBand={bandOpen}
            place={placeName}
            hasState={Boolean(enxoval.state)}
            hasCity={Boolean(city)}
            suggestions={suggestions}
            addingName={addingName}
            focusTitle={focusTitle}
            error={error}
            onAddSuggestion={(name, room) => void addSuggestion(name, room)}
            onNavigate={onNavigate}
            onBack={onBack}
          />
        );
      case "stage":
        return (
          <StageScreen
            periodId={screen.periodId}
            plan={plan}
            moveDate={enxoval.moveDate}
            showBand={bandOpen}
            busyId={busyItemId}
            focusTitle={focusTitle}
            error={error}
            onPickWeek={(id, week) => void pickWeek(id, week)}
            onBack={onBack}
          />
        );
      case "rooms":
        return <RoomsScreen categories={categories} focusTitle={focusTitle} onAddRoom={onAddRoom} onBack={onBack} />;
      case "all":
        return (
          <HandoverAll
            handover={handover}
            moveDate={enxoval.moveDate}
            focusTitle={focusTitle}
            onNavigate={onNavigate}
            onBack={onBack}
            showToast={showToast}
          />
        );
      case "step":
        return (
          <StepDetail
            stepId={screen.stepId}
            moveDate={enxoval.moveDate}
            handover={handover}
            focusTitle={focusTitle}
            onMeasure={measure}
            onBack={onBack}
            showToast={showToast}
          />
        );
    }
  }

  return (
    <PurchaseTimingProvider items={items} moveDate={enxoval.moveDate} tier={enxoval.spendingTier} monthlyBudgetCents={enxoval.monthlyBudgetCents} placements={plan.byId} onUpdate={onUpdateItem}>
      {/* A chave por caminho remonta a tela a cada troca (título, foco e rolagem). */}
      <div className="pp" key={path}>{renderScreen()}</div>
    </PurchaseTimingProvider>
  );
}
