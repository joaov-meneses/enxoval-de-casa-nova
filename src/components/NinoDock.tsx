import { useRef } from "react";
import { Button } from "@/src/components/ui/button";
import type { useWorkspace } from "@/src/hooks/useWorkspace";
import { Nino } from "./Nino";
import { NinoAssistant } from "./NinoAssistant";
import { useFabYield } from "./useFabYield";

type Workspace = ReturnType<typeof useWorkspace>;

/* Controles que o botão de canto do computador não deve cobrir com a página no topo. */
const CORNER_AVOID =
  "#workspace-main :is(.desktop-add-item, .list-section-heading button, .overview-order button, .rooms-toolbar button, .list-search > button, .overview-room > small, .overview-room > svg)";

/** O Nino só aparece com um enxoval ativo e ligado no servidor. */
const isAvailable = (workspace: Pick<Workspace, "activeEnxoval" | "ninoStatus">) =>
  Boolean(workspace.activeEnxoval && workspace.ninoStatus?.available);

/** Quinto item da barra inferior, no celular: no lugar de um botão flutuante sobre a lista. */
export function NinoNavButton({ workspace }: { workspace: Workspace }) {
  if (!isAvailable(workspace)) return null;
  return (
    <Button
      variant="brand"
      size="brand"
      type="button"
      className="nino-nav-button"
      aria-label="Abrir o Nino"
      aria-haspopup="dialog"
      onClick={() => workspace.openNino(undefined, "bottom_nav")}
    >
      <Nino pose="wave" size={22} animated={false} />
      <span>Nino</span>
    </Button>
  );
}

/**
 * O Nino em todas as telas do app: a única janela de conversa (fica montada, então a conversa sobrevive à troca de
 * tela) e o botão de canto do computador. Vive só no layout autenticado.
 */
export function NinoDock({ workspace }: { workspace: Workspace }) {
  const {
    activeEnxoval, categories, items, isLoading, workspaceView, ninoPanel, setNinoPanel, ninoStatus, setNinoStatus,
    ninoContext, ninoRoomName, openNino, applyNinoProposal,
  } = workspace;
  const cornerRef = useRef<HTMLButtonElement>(null);
  useFabYield(cornerRef, [workspaceView, items.length, isLoading, activeEnxoval?.id, ninoStatus?.available], {
    media: "(min-width: 1024px)",
    avoid: CORNER_AVOID,
  });
  if (!activeEnxoval) return null;
  return (
    <>
      {isAvailable(workspace) && (
        <button
          type="button"
          ref={cornerRef}
          className="nino-dock-corner"
          aria-label="Abrir o Nino"
          aria-haspopup="dialog"
          aria-expanded={Boolean(ninoPanel)}
          onClick={() => openNino(undefined, "corner")}
        >
          <Nino pose="wave" size={28} animated={false} />
          <span>Nino</span>
        </button>
      )}
      <NinoAssistant
        open={ninoPanel}
        context={{ ...ninoContext, roomName: ninoRoomName }}
        onClose={() => setNinoPanel(null)}
        enxovalId={activeEnxoval.id}
        categories={categories}
        status={ninoStatus}
        onStatus={setNinoStatus}
        onApply={applyNinoProposal}
      />
    </>
  );
}
