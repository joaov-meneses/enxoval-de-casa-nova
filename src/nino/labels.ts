const LONG_DATE = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "24 de janeiro de 2027", de uma data AAAA-MM-DD, sem depender do fuso do aparelho. */
export function longDate(iso: string) {
  return LONG_DATE.format(new Date(`${iso}T12:00:00Z`));
}
