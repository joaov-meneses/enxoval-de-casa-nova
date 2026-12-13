// Folhas do "Até a chave": previsão das chaves, nova etapa e mudar o mês.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "@/src/components/ui/button";
import { Checkbox } from "@/src/components/ui/checkbox";
import { Input } from "@/src/components/ui/input";
import { Label } from "@/src/components/ui/label";
import {
  HANDOVER_FUTURE_YEARS,
  HANDOVER_PAST_YEARS,
  HANDOVER_TITLE_MAX,
  monthKeyOf,
  shiftMonth,
  type HandoverState,
} from "../../../shared/handover";
import { longMonth, stepMonthOptions, type HandoverTimeline, type TimelineStep } from "../../planning/handover";
import { Dialog } from "../Dialog";
import { Select } from "../Select";
import "../../handover.css";
import "./plan.css";

type KeysInput = { keysExpectedOn: string | null; offPlan: boolean | null };

function useSubmit(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Ops, tropeçamos aqui. Tente de novo em instantes.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const close = () => {
    if (busy) return;
    setError("");
    onClose();
  };
  return { busy, error, run, close };
}

/** Mês e ano das chaves, compartilhados entre a folha e o fluxo guiado. */
export function useKeysForm(state: HandoverState, moveDate: string | null) {
  const initial = state.keysExpectedOn ?? moveDate ?? `${shiftMonth(monthKeyOf(new Date()), 6)}-15`;
  const [month, setMonth] = useState(initial.slice(5, 7));
  const [year, setYear] = useState(initial.slice(0, 4));
  const [offPlan, setOffPlan] = useState(state.offPlan ?? true);
  return {
    month, setMonth, year, setYear, offPlan, setOffPlan,
    reset() {
      setMonth(initial.slice(5, 7));
      setYear(initial.slice(0, 4));
      setOffPlan(state.offPlan ?? true);
    },
    value(): KeysInput {
      const chosen = `${year}-${month}`;
      // Só mês e ano: guardamos o meio do mês. Se o mês não mudou, mantemos o dia que já estava.
      return { keysExpectedOn: state.keysExpectedOn?.startsWith(chosen) ? state.keysExpectedOn : `${chosen}-15`, offPlan };
    },
  };
}

export function KeysFields({ form, disabled }: { form: ReturnType<typeof useKeysForm>; disabled: boolean }) {
  const id = useId();
  const nowYear = new Date().getFullYear();
  const years = Array.from({ length: HANDOVER_PAST_YEARS + HANDOVER_FUTURE_YEARS + 1 }, (_, index) => String(nowYear - HANDOVER_PAST_YEARS + index));
  return (
    <>
      <div className="hv-form-row">
        <div className="hv-field">
          <Label htmlFor={`${id}-month`}>Mês</Label>
          <Select
            id={`${id}-month`}
            value={form.month}
            disabled={disabled}
            options={Array.from({ length: 12 }, (_, index) => {
              const value = String(index + 1).padStart(2, "0");
              return { value, label: longMonth(`2000-${value}`).split(" de ")[0] };
            })}
            onChange={form.setMonth}
          />
        </div>
        <div className="hv-field">
          <Label htmlFor={`${id}-year`}>Ano</Label>
          <Select id={`${id}-year`} value={form.year} disabled={disabled} options={years.map((value) => ({ value, label: value }))} onChange={form.setYear} />
        </div>
      </div>
      <Label htmlFor={`${id}-plan`} className="plan-check">
        <Checkbox id={`${id}-plan`} checked={form.offPlan} disabled={disabled} onCheckedChange={(checked) => form.setOffPlan(checked === true)} />
        <span>Comprei na planta</span>
      </Label>
    </>
  );
}

export function KeysDateDialog({ isOpen, state, moveDate, onClose, onSave }: {
  isOpen: boolean;
  state: HandoverState;
  moveDate: string | null;
  onClose: () => void;
  onSave: (input: KeysInput) => Promise<void>;
}) {
  const { busy, error, run, close } = useSubmit(onClose);
  const form = useKeysForm(state, moveDate);
  useEffect(() => {
    // Só ao abrir: depois, quem manda é a escolha da pessoa.
    if (isOpen) form.reset();
  }, [isOpen]);

  const save = (input: KeysInput) =>
    void run(async () => {
      await onSave(input);
      onClose();
    });

  return (
    <Dialog title="Previsão das chaves" isOpen={isOpen} onClose={close} busy={busy} className="plan-sheet">
      <form className="hv-form" onSubmit={(event: FormEvent) => { event.preventDefault(); save(form.value()); }}>
        <p className="hv-form-hint">Basta o mês e o ano. Se a construtora mudar a data, é só voltar aqui: as etapas se ajustam sozinhas.</p>
        <KeysFields form={form} disabled={busy} />
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="hv-form-actions">
          {state.keysExpectedOn && (
            <Button variant="brand" size="brand" type="button" className="button button-outline" disabled={busy}
              onClick={() => save({ keysExpectedOn: null, offPlan: form.offPlan })}>
              Ainda não sei
            </Button>
          )}
          <Button variant="brand" size="brand" type="submit" className="button button-dark" disabled={busy}>
            {busy ? "Salvando…" : "Salvar previsão"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function monthOptions(months: string[]) {
  return months.map((month) => ({ value: month, label: longMonth(month) }));
}

export function AddStepDialog({ isOpen, timeline, onClose, onSave }: {
  isOpen: boolean;
  timeline: HandoverTimeline;
  onClose: () => void;
  onSave: (input: { title: string; month: string }) => Promise<void>;
}) {
  const id = useId();
  const { busy, error, run, close } = useSubmit(onClose);
  const [title, setTitle] = useState("");
  const [month, setMonth] = useState(timeline.currentMonth);
  useEffect(() => {
    if (!isOpen) return;
    setTitle("");
    setMonth(timeline.currentMonth);
  }, [isOpen]);
  const options = useMemo(() => monthOptions(stepMonthOptions(timeline)), [timeline]);
  const trimmed = title.trim();

  return (
    <Dialog title="Nova etapa" isOpen={isOpen} onClose={close} busy={busy} className="plan-sheet">
      <form
        className="hv-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmed) void run(async () => { await onSave({ title: trimmed, month }); onClose(); });
        }}
      >
        <div className="hv-field">
          <Label htmlFor={`${id}-title`}>O que precisa ser feito</Label>
          <Input
            id={`${id}-title`}
            value={title}
            maxLength={HANDOVER_TITLE_MAX}
            placeholder="Ex.: pedir orçamento de cortinas"
            disabled={busy}
            aria-describedby={`${id}-count`}
            onChange={(event) => setTitle(event.target.value)}
            required
          />
          <span id={`${id}-count`} className="hv-count">{title.length}/{HANDOVER_TITLE_MAX} caracteres</span>
        </div>
        <div className="hv-field">
          <Label htmlFor={`${id}-month`}>Mês</Label>
          <Select id={`${id}-month`} value={month} disabled={busy} options={options} onChange={setMonth} />
        </div>
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="hv-form-actions">
          <Button variant="brand" size="brand" type="submit" className="button button-dark" disabled={busy || !trimmed}>
            {busy ? "Salvando…" : "Adicionar etapa"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MoveStepDialog({ step, timeline, onClose, onSave }: {
  step: TimelineStep | null;
  timeline: HandoverTimeline;
  onClose: () => void;
  onSave: (step: TimelineStep, month: string | null) => Promise<void>;
}) {
  const id = useId();
  const { busy, error, run, close } = useSubmit(onClose);
  const SUGGESTION = "suggestion";
  const [value, setValue] = useState("");
  useEffect(() => {
    if (step) setValue(step.month ?? timeline.currentMonth);
  }, [step?.id]);
  const options = useMemo(() => {
    const months = monthOptions(stepMonthOptions(timeline, [step?.month ?? null, step?.suggestedMonth ?? null]));
    return step && !step.custom && step.moved && step.suggestedMonth
      ? [{ value: SUGGESTION, label: `Voltar para a sugestão · ${longMonth(step.suggestedMonth)}` }, ...months]
      : months;
  }, [timeline, step]);

  return (
    <Dialog title="Mudar o mês da etapa" isOpen={Boolean(step)} onClose={close} busy={busy} className="plan-sheet">
      {step && (
        <form
          className="hv-form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => { await onSave(step, value === SUGGESTION ? null : value); onClose(); });
          }}
        >
          <p className="hv-form-title">{step.title}</p>
          {!step.custom && <p className="hv-form-hint">Escolhendo um mês, esta etapa fica nele mesmo se a previsão das chaves mudar.</p>}
          <div className="hv-field">
            <Label htmlFor={`${id}-month`}>Mês</Label>
            <Select id={`${id}-month`} value={value} disabled={busy} options={options} onChange={setValue} />
          </div>
          {error && <p role="alert" className="form-error">{error}</p>}
          <div className="hv-form-actions">
            <Button variant="brand" size="brand" type="submit" className="button button-dark" disabled={busy || !value}>
              {busy ? "Salvando…" : "Salvar mês"}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
