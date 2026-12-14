// Moldura das subtelas do Planejamento: "‹ Voltar", título que recebe o foco, erro e as peças que se repetem
// (linha de atalho e folha curta).
import { useEffect, useRef, type ReactNode } from "react";
import { AlertCircle, ChevronLeft, ChevronRight } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import type { PlanScreen as Screen } from "../../../shared/planRoute";
import { Dialog } from "../Dialog";
import "./plan.css";

export type PlanNavigate = (screen: Screen, options?: { replace?: boolean }) => void;

export function PlanScreen({ title, backLabel, onBack, focusTitle, error, children }: {
  title: string;
  /** Para onde o "Voltar" leva; sem `onBack` (início) não há botão. */
  backLabel?: string;
  onBack?: () => void;
  /** Falso só na primeira tela aberta, para não roubar o foco ao carregar a página. */
  focusTitle: boolean;
  error?: string;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focus = useRef(focusTitle);
  useEffect(() => {
    if (!focus.current) return;
    const toTop = () => window.scrollTo({ top: 0, behavior: "instant" });
    toTop();
    // O navegador restaura a rolagem ao voltar; a segunda passada vale sobre ela.
    const frame = window.requestAnimationFrame(toTop);
    heading.current?.focus({ preventScroll: true });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="plan-screen">
      {onBack && (
        <Button variant="brand" size="brand" type="button" className="plan-back" aria-label={`Voltar para ${backLabel}`} onClick={onBack}>
          <ChevronLeft size={18} aria-hidden="true" /> Voltar
        </Button>
      )}
      <h2 ref={heading} tabIndex={-1} className="plan-title">{title}</h2>
      {error && (
        <p className="pp-error" role="alert">
          <AlertCircle size={16} aria-hidden="true" /> {error}
        </p>
      )}
      {children}
    </div>
  );
}

/** Linha inteira clicável: nome, um resumo curto e a seta. */
export function PlanLink({ label, detail, icon, onClick }: {
  label: string;
  detail?: ReactNode;
  icon?: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button variant="brand" size="brand" type="button" className="plan-link" onClick={onClick}>
      {icon && <span className="plan-link-icon" aria-hidden="true">{icon}</span>}
      <span className="plan-link-text">
        <strong>{label}</strong>
        {detail && <span>{detail}</span>}
      </span>
      <ChevronRight size={18} aria-hidden="true" className="plan-link-chevron" />
    </Button>
  );
}

/** Folha curta: sobe de baixo no celular, com altura máxima e rolagem própria. */
export function PlanSheet({ title, open, onClose, busy, children }: {
  title: string;
  open: boolean;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog title={title} isOpen={open} onClose={onClose} busy={busy} className="plan-sheet">
      <div className="plan-sheet-body">{children}</div>
    </Dialog>
  );
}
