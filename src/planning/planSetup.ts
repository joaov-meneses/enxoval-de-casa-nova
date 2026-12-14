/** Fluxo guiado do Planejamento: só pergunta o que ainda não foi respondido (no onboarding ou na própria tela). */

export type SetupStep = "keys" | "place" | "tier";

export function pendingSetupSteps({ enxoval, keysExpectedOn, canEdit, canEditDate }: {
  enxoval: { state: string | null; moveDate: string | null };
  keysExpectedOn: string | null;
  /** Dono do enxoval: data da mudança, lugar e perfil de gasto. */
  canEdit: boolean;
  /** Quem pode informar a previsão das chaves. */
  canEditDate: boolean;
}) {
  // O onboarding sempre grava o estado (e, com ele, o perfil de gasto e a resposta sobre a data):
  // sem estado, a pessoa nunca respondeu.
  const answered = enxoval.state !== null;
  const steps: SetupStep[] = [];
  if (keysExpectedOn === null && canEditDate) steps.push("keys");
  if (!answered && canEdit) steps.push("place", "tier");
  return { steps, askMoveDate: !answered && canEdit && enxoval.moveDate === null };
}
