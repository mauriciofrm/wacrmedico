import { utcToZoned } from "@/lib/agenda/slots";

export const CLINIC_TZ = "America/Sao_Paulo";

/** Today's date ('YYYY-MM-DD') on the clinic's clock. */
export function clinicToday(): string {
  return utcToZoned(new Date(), CLINIC_TZ).day;
}

/** '2026-12-04' → '04/12/2026' */
export function brDate(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export function brl(value: number): string {
  return BRL.format(value);
}

export const SETUP_HINT =
  "Falta executar o arquivo consultorio-setup.sql no SQL Editor do Supabase.";

/** PostgREST / Postgres codes for "table or column does not exist". */
export function isMissingSchema(code: string | undefined): boolean {
  return code === "42P01" || code === "PGRST205" || code === "PGRST204" || code === "42703";
}

export const selectClass =
  "h-8 rounded-lg border border-border bg-muted px-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50";
