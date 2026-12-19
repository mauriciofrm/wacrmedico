export type AppointmentStatus =
  | "scheduled"
  | "confirmed"
  | "done"
  | "no_show"
  | "cancelled";

export const APPOINTMENT_STATUSES: AppointmentStatus[] = [
  "scheduled",
  "confirmed",
  "done",
  "no_show",
  "cancelled",
];

export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  scheduled: "Agendada",
  confirmed: "Confirmada",
  done: "Atendida",
  no_show: "Faltou",
  cancelled: "Cancelada",
};

export interface Appointment {
  id: string;
  account_id: string;
  contact_id: string | null;
  conversation_id: string | null;
  patient_name: string;
  patient_phone: string | null;
  starts_at: string;
  ends_at: string;
  location: string | null;
  status: AppointmentStatus;
  notes: string | null;
  source: "manual" | "ai";
  visit_type?: string | null;
  price?: number | null;
  on_plan?: boolean | null;
  /** Manual answer to "first visit?"; null lets the CRM work it out. */
  first_visit?: boolean | null;
  reminder_sent_at?: string | null;
  reminder_status?: "sent" | "manual" | "failed" | null;
}

/** Stored in appointments.visit_type. */
export const MODALITIES = ["Presencial", "Online"] as const;

/** "Online" when the place is the online option, in-person otherwise. */
export function modalityForLocation(location: string | null | undefined): string {
  return (location ?? "").trim().toLowerCase() === "online" ? "Online" : "Presencial";
}
