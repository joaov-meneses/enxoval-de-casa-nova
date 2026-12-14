// Campos de lugar e perfil de gasto, usados no fluxo guiado e em Minha mudança.
import { useId } from "react";
import { MapPin } from "@/src/components/icons";
import { Label } from "@/src/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/src/components/ui/radio-group";
import { citiesOfState, cityById, TRAIT_COPY } from "../../onboarding/regions";
import { STATES } from "../../onboarding/plan";
import { SPENDING_TIER_INFO, SPENDING_TIERS, type SpendingTier } from "../../planning/spending";
import { Select } from "../Select";

export function PlaceFields({ uf, city, disabled, onState, onCity }: {
  uf: string;
  city: string;
  disabled: boolean;
  onState: (uf: string) => void;
  onCity: (city: string) => void;
}) {
  const id = useId();
  const chosen = cityById(city || null);
  return (
    <>
      <div className="plan-field">
        <Label htmlFor={`${id}-state`}>Estado</Label>
        <Select
          id={`${id}-state`}
          value={uf}
          disabled={disabled}
          options={[
            ...(uf ? [] : [{ value: "", label: "Escolha o estado" }]),
            ...STATES.map((state) => ({ value: state.uf, label: state.name })),
          ]}
          onChange={(value) => value && value !== uf && onState(value)}
        />
      </div>
      <div className="plan-field">
        <Label htmlFor={`${id}-city`}>Cidade</Label>
        <Select
          id={`${id}-city`}
          value={city}
          disabled={disabled || !uf}
          options={[{ value: "", label: "Outra cidade" }, ...citiesOfState(uf || null).map((entry) => ({ value: entry.id, label: entry.name }))]}
          onChange={onCity}
        />
      </div>
      {chosen && chosen.traits.length > 0 && (
        <p className="pp-city-note">
          <MapPin size={14} aria-hidden="true" />
          <span>{chosen.name}: {chosen.traits.map((trait) => TRAIT_COPY[trait]).join("; ")}.</span>
        </p>
      )}
    </>
  );
}

export function TierChoices({ value, disabled, onChange }: {
  value: SpendingTier;
  disabled: boolean;
  onChange: (tier: SpendingTier) => void;
}) {
  const id = useId();
  return (
    <RadioGroup value={value} disabled={disabled} onValueChange={(next) => onChange(next as SpendingTier)} aria-label="Perfil de gasto" className="plan-choices">
      {SPENDING_TIERS.map((tier) => (
        <Label key={tier} htmlFor={`${id}-${tier}`} className={`plan-choice${value === tier ? " is-selected" : ""}`}>
          <RadioGroupItem id={`${id}-${tier}`} value={tier} />
          <strong>{SPENDING_TIER_INFO[tier].label}</strong>
          <span>{SPENDING_TIER_INFO[tier].tagline}</span>
        </Label>
      ))}
    </RadioGroup>
  );
}
