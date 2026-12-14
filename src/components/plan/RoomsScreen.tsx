// Ambientes reais do enxoval, cada um abrindo o diálogo de medidas que já existe.
import { Check, Plus } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { openRoomMeasures, useFitState } from "../../fit/store";
import type { EnxovalCategory } from "../../types";
import { PlanLink, PlanScreen } from "./PlanScreen";

export function RoomsScreen({ categories, focusTitle, onAddRoom, onBack }: {
  categories: EnxovalCategory[];
  focusTitle: boolean;
  onAddRoom: () => void;
  onBack: () => void;
}) {
  const { spaces, status } = useFitState();
  return (
    <PlanScreen title="Ambientes e medidas" backLabel="Planejamento" onBack={onBack} focusTitle={focusTitle}>
      {categories.length === 0 ? (
        <p>Ainda não há ambientes. Crie o primeiro para anotar as medidas.</p>
      ) : (
        <div className="plan-list">
          {categories.map((category) => {
            const measured = spaces.some((space) => space.categoryId === category.id);
            const measures = status === "loading" ? "Carregando medidas…"
              : status === "error" ? "Toque para ver as medidas"
              : measured ? "Medidas anotadas" : "Sem medidas";
            return (
              <PlanLink
                key={category.id}
                icon={measured ? <Check size={18} /> : undefined}
                label={category.name}
                detail={category.locked ? `${measures} · Trancado` : measures}
                onClick={() => openRoomMeasures(category.id, "plan_rooms")}
              />
            );
          })}
        </div>
      )}
      <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={onAddRoom}>
        <Plus size={16} aria-hidden="true" /> Adicionar outro ambiente
      </Button>
    </PlanScreen>
  );
}
