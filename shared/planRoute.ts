/**
 * Subtelas do Planejamento, em subcaminhos de `/app/:enxoval/plano`. Subcaminho (e não hash) para reaproveitar o
 * histórico do navegador, sobreviver a recarregar e entrar nos modelos de rota do analytics sem identificadores.
 */

/** Mesma lista de `PeriodId` em `src/planning/purchasePlan.ts`; a URL usa nomes legíveis. */
const PERIOD_SLUGS = {
  before: "antes",
  week1: "primeira-semana",
  month1: "primeiro-mes",
  month3: "meses-2-e-3",
  month6: "meses-4-a-6",
  later: "depois",
} as const;
export type PlanPeriodId = keyof typeof PERIOD_SLUGS;

export type PlanScreen =
  | { name: "home" }
  | { name: "setup" }
  | { name: "move" }
  | { name: "money" }
  | { name: "month"; month: string }
  | { name: "stages" }
  | { name: "stage"; periodId: PlanPeriodId }
  | { name: "rooms" }
  | { name: "all" }
  | { name: "step"; stepId: string };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Id vindo da URL: nunca vazio, sem barra, controle ou `..`. Lança quando inválido. */
export function decodeRouteId(segment: string) {
  const id = decodeURIComponent(segment);
  if (!id || /[/\\\u0000-\u001f\u007f]/.test(id) || id === "." || id === "..")
    throw new Error("Invalid route ID");
  return id;
}

/** Segmentos depois de `plano`. `null` quando o caminho não existe. */
export function parsePlanSegments(segments: string[]): PlanScreen | null {
  const [first, second, third] = segments;
  if (segments.length === 0) return { name: "home" };
  if (segments.length === 1) {
    if (first === "previsao") return { name: "setup" };
    if (first === "mudanca") return { name: "move" };
    if (first === "dinheiro") return { name: "money" };
    if (first === "ambientes") return { name: "rooms" };
    if (first === "ate-a-chave") return { name: "all" };
    return null;
  }
  if (first === "dinheiro") {
    if (second === "etapas" && segments.length === 2) return { name: "stages" };
    if (second === "etapas" && segments.length === 3) {
      const periodId = (Object.keys(PERIOD_SLUGS) as PlanPeriodId[]).find((id) => PERIOD_SLUGS[id] === third);
      return periodId ? { name: "stage", periodId } : null;
    }
    if (second === "mes" && segments.length === 3 && MONTH.test(third)) return { name: "month", month: third };
    return null;
  }
  if (first === "ate-a-chave" && second === "etapa" && segments.length === 3) {
    try {
      return { name: "step", stepId: decodeRouteId(third) };
    } catch {
      return null;
    }
  }
  return null;
}

/** Segmentos já codificados para a URL. */
export function planSegments(screen: PlanScreen): string[] {
  switch (screen.name) {
    case "home": return [];
    case "setup": return ["previsao"];
    case "move": return ["mudanca"];
    case "money": return ["dinheiro"];
    case "month": return ["dinheiro", "mes", screen.month];
    case "stages": return ["dinheiro", "etapas"];
    case "stage": return ["dinheiro", "etapas", PERIOD_SLUGS[screen.periodId]];
    case "rooms": return ["ambientes"];
    case "all": return ["ate-a-chave"];
    case "step": return ["ate-a-chave", "etapa", encodeURIComponent(screen.stepId)];
  }
}

/** Modelo para o analytics: id de etapa e mês nunca saem. */
export function planTemplate(screen: PlanScreen): string {
  if (screen.name === "step") return "ate-a-chave/etapa/:etapa";
  if (screen.name === "month") return "dinheiro/mes/:mes";
  return planSegments(screen).join("/");
}

export function planParent(screen: PlanScreen): PlanScreen {
  if (screen.name === "month" || screen.name === "stages") return { name: "money" };
  if (screen.name === "stage") return { name: "stages" };
  if (screen.name === "step") return { name: "all" };
  return { name: "home" };
}
