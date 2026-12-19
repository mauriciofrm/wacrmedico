"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  isDate,
  isTime,
  utcToZoned,
  zonedToUtc,
  type AgendaSettings,
} from "@/lib/agenda/slots";
import {
  APPOINTMENT_STATUSES,
  STATUS_LABEL,
  MODALITIES,
  modalityForLocation,
  type Appointment,
  type AppointmentStatus,
} from "./types";

interface ContactHit {
  id: string;
  name: string | null;
  phone: string | null;
}

interface AppointmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AgendaSettings;
  /** Editing when set; creating otherwise. */
  appointment: Appointment | null;
  /** Prefill for a new appointment. */
  defaultDay: string;
  defaultTime: string;
  defaultLocation: string;
  canEdit: boolean;
  onSaved: () => void;
}

const selectClass =
  "h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60";

/** Strip characters that would break a PostgREST `or=` filter. */
function safeTerm(raw: string): string {
  return raw.replace(/[,()%*\\]/g, " ").trim();
}

export function AppointmentDialog({
  open,
  onOpenChange,
  settings,
  appointment,
  defaultDay,
  defaultTime,
  defaultLocation,
  canEdit,
  onSaved,
}: AppointmentDialogProps) {
  const supabase = createClient();
  const router = useRouter();
  const { accountId, user } = useAuth();

  const [patientName, setPatientName] = useState("");
  const [patientPhone, setPatientPhone] = useState("");
  const [contactId, setContactId] = useState<string | null>(null);
  const [day, setDay] = useState("");
  const [time, setTime] = useState("");
  const [location, setLocation] = useState("");
  const [status, setStatus] = useState<AppointmentStatus>("scheduled");
  const [notes, setNotes] = useState("");
  const [visitType, setVisitType] = useState("");
  const [price, setPrice] = useState("");
  const [onPlan, setOnPlan] = useState(false);
  // "" lets the CRM work out whether it is a first visit.
  const [firstVisit, setFirstVisit] = useState<"" | "yes" | "no">("");
  const [saving, setSaving] = useState(false);
  const [sendingNow, setSendingNow] = useState<"reminder" | "followup" | null>(null);

  const [hits, setHits] = useState<ContactHit[]>([]);
  const searchSeq = useRef(0);

  // Prop-driven reset each time the dialog opens.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return;
    if (appointment) {
      const z = utcToZoned(appointment.starts_at, settings.timezone);
      setPatientName(appointment.patient_name);
      setPatientPhone(appointment.patient_phone ?? "");
      setContactId(appointment.contact_id);
      setDay(z.day);
      setTime(z.time);
      setLocation(appointment.location ?? "");
      setStatus(appointment.status);
      setNotes(appointment.notes ?? "");
      setVisitType(
        MODALITIES.includes(appointment.visit_type as (typeof MODALITIES)[number])
          ? (appointment.visit_type as string)
          : modalityForLocation(appointment.location),
      );
      setPrice(appointment.price != null ? String(appointment.price) : "");
      setOnPlan(Boolean(appointment.on_plan));
      setFirstVisit(
        appointment.first_visit === true ? "yes" : appointment.first_visit === false ? "no" : "",
      );
    } else {
      setPatientName("");
      setPatientPhone("");
      setContactId(null);
      setDay(defaultDay);
      setTime(defaultTime);
      setLocation(defaultLocation);
      setStatus("scheduled");
      setNotes("");
      setVisitType(modalityForLocation(defaultLocation));
      setPrice("");
      setOnPlan(false);
      setFirstVisit("");
    }
    setHits([]);
  }, [open, appointment, defaultDay, defaultTime, defaultLocation, settings.timezone]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Suggest existing patients while the name is being typed.
  useEffect(() => {
    if (!open || !accountId || contactId) return;
    const term = safeTerm(patientName);
    const seq = ++searchSeq.current;
    if (term.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      const { data } = await supabase
        .from("contacts")
        .select("id, name, phone")
        .eq("account_id", accountId)
        .or(`name.ilike.%${term}%,phone.ilike.%${term}%`)
        .order("name")
        .limit(6);
      if (seq !== searchSeq.current) return;
      setHits((data ?? []) as ContactHit[]);
    }, 250);
    return () => clearTimeout(timer);
  }, [open, accountId, contactId, patientName, supabase]);

  function pickContact(c: ContactHit) {
    setContactId(c.id);
    setPatientName(c.name || c.phone || "");
    setPatientPhone(c.phone ?? "");
    setHits([]);
  }

  async function save() {
    if (!accountId) return;
    const name = patientName.trim();
    if (!name) {
      toast.error("Informe o nome do paciente.");
      return;
    }
    if (!isDate(day) || !isTime(time)) {
      toast.error("Informe a data e o horário da consulta.");
      return;
    }
    const priceNumber = price.trim() ? Number(price.replace(",", ".")) : null;
    if (priceNumber !== null && (!Number.isFinite(priceNumber) || priceNumber < 0)) {
      toast.error("Confira o valor da consulta.");
      return;
    }
    const startsAt = zonedToUtc(day, time, settings.timezone);
    const endsAt = new Date(startsAt.getTime() + settings.slotMinutes * 60_000);
    const payload = {
      contact_id: contactId,
      patient_name: name,
      patient_phone: patientPhone.trim() || null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      location: location || null,
      status,
      notes: notes.trim() || null,
      visit_type: visitType.trim() || null,
      price: priceNumber,
      on_plan: onPlan,
      // Sent only when it matters, so a database without the column
      // (agenda-primeira-consulta.sql) keeps saving appointments.
      ...(firstVisit !== "" || appointment?.first_visit != null
        ? { first_visit: firstVisit === "" ? null : firstVisit === "yes" }
        : {}),
    };

    setSaving(true);
    const { error } = appointment
      ? await supabase.from("appointments").update(payload).eq("id", appointment.id)
      : await supabase.from("appointments").insert({
          ...payload,
          account_id: accountId,
          user_id: user?.id ?? null,
          source: "manual",
        });
    setSaving(false);

    if (error) {
      toast.error(
        error.code === "23505"
          ? "Já existe uma consulta marcada nesse dia e horário."
          : error.code === "PGRST204"
            ? firstVisit !== ""
              ? "Para definir a primeira consulta à mão, execute o arquivo agenda-primeira-consulta.sql no SQL Editor do Supabase."
              : "Falta executar o arquivo consultorio-setup.sql no SQL Editor do Supabase."
            : `Não foi possível salvar: ${error.message}`,
      );
      return;
    }
    toast.success(appointment ? "Consulta atualizada." : "Consulta agendada.");
    syncGoogle();
    onOpenChange(false);
    onSaved();
  }

  /** Push the change to Google Calendar right away (no-op when the
   *  link is off); the timer would get there a few minutes later. */
  function syncGoogle() {
    void fetch("/api/agenda/google/sync", { method: "POST" }).catch(() => {});
  }

  async function cancelAppointment() {
    if (!appointment) return;
    setSaving(true);
    const { error } = await supabase
      .from("appointments")
      .update({ status: "cancelled" })
      .eq("id", appointment.id);
    setSaving(false);
    if (error) {
      toast.error(`Não foi possível cancelar: ${error.message}`);
      return;
    }
    toast.success("Consulta cancelada. O horário voltou a ficar livre.");
    syncGoogle();
    onOpenChange(false);
    onSaved();
  }

  async function openConversation() {
    if (!contactId) return;
    const { data } = await supabase
      .from("conversations")
      .select("id")
      .eq("contact_id", contactId)
      .order("last_message_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data?.id) router.push(`/inbox?c=${data.id}`);
    else toast.info("Este paciente ainda não tem conversa no WhatsApp.");
  }

  const locationOptions =
    location && !settings.locations.includes(location)
      ? [...settings.locations, location]
      : settings.locations;

  async function sendNow(kind: "reminder" | "followup") {
    if (!appointment) return;
    setSendingNow(kind);
    const res = await fetch("/api/agenda/send-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appointment_id: appointment.id, kind }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    setSendingNow(null);
    if (!res || !res.ok) {
      toast.error(data?.error ?? "Não foi possível enviar.");
      return;
    }
    toast.success(
      kind === "reminder"
        ? "Lembrete enviado pelo WhatsApp."
        : "Pergunta de pós-consulta enviada pelo WhatsApp.",
    );
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{appointment ? "Consulta" : "Nova consulta"}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="ag-name">Paciente</Label>
            <Input
              id="ag-name"
              value={patientName}
              disabled={!canEdit}
              onChange={(e) => {
                setPatientName(e.target.value);
                // Typing again detaches the picked contact.
                if (contactId) setContactId(null);
              }}
              placeholder="Nome ou telefone"
              autoComplete="off"
            />
            {hits.length > 0 && (
              <ul className="overflow-hidden rounded-lg border border-border">
                {hits.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => pickContact(c)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted"
                    >
                      <span className="truncate text-foreground">
                        {c.name || "Sem nome"}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {c.phone}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {contactId ? (
              <p className="text-xs text-muted-foreground">
                Vinculada ao cadastro do paciente.{" "}
                <button
                  type="button"
                  onClick={openConversation}
                  className="text-primary underline-offset-2 hover:underline"
                >
                  Abrir conversa
                </button>
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Sem vínculo com o cadastro. Escolha um paciente da lista para vincular.
              </p>
            )}
          </div>

          <div className="grid gap-2">
            <Label htmlFor="ag-phone">Telefone</Label>
            <Input
              id="ag-phone"
              value={patientPhone}
              disabled={!canEdit}
              onChange={(e) => setPatientPhone(e.target.value)}
              placeholder="Opcional"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="ag-day">Data</Label>
              <Input
                id="ag-day"
                type="date"
                value={day}
                disabled={!canEdit}
                onChange={(e) => setDay(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ag-time">Horário</Label>
              <Input
                id="ag-time"
                type="time"
                value={time}
                disabled={!canEdit}
                onChange={(e) => setTime(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="ag-location">Local</Label>
              <select
                id="ag-location"
                value={location}
                disabled={!canEdit}
                onChange={(e) => {
                  setLocation(e.target.value);
                  if (e.target.value) setVisitType(modalityForLocation(e.target.value));
                }}
                className={selectClass}
              >
                <option value="">Não informado</option>
                {locationOptions.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ag-status">Situação</Label>
              <select
                id="ag-status"
                value={status}
                disabled={!canEdit}
                onChange={(e) => setStatus(e.target.value as AppointmentStatus)}
                className={selectClass}
              >
                {APPOINTMENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="ag-type">Tipo de consulta</Label>
              <select
                id="ag-type"
                value={visitType}
                disabled={!canEdit}
                onChange={(e) => setVisitType(e.target.value)}
                className={selectClass}
              >
                {MODALITIES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ag-price">Valor (R$)</Label>
              <Input
                id="ag-price"
                inputMode="decimal"
                value={price}
                disabled={!canEdit}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="Opcional"
              />
            </div>
          </div>

          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium text-foreground">Atendimento é</legend>
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: false, label: "Individual" },
                { value: true, label: "Plano de acompanhamento" },
              ].map((opt) => (
                <label
                  key={opt.label}
                  className={
                    onPlan === opt.value
                      ? "flex cursor-pointer items-center gap-2 rounded-lg border border-primary bg-primary/10 px-3 py-2 text-sm font-medium text-foreground"
                      : "flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  }
                >
                  <input
                    type="radio"
                    name="ag-plan"
                    checked={onPlan === opt.value}
                    disabled={!canEdit}
                    onChange={() => setOnPlan(opt.value)}
                    className="h-4 w-4 accent-primary"
                  />
                  {opt.label}
                </label>
              ))}
            </div>
            {onPlan && (
              <p className="text-xs text-muted-foreground">
                Ao marcar como realizada, esta consulta entra sozinha na contagem do plano do
                paciente, na aba Planos.
              </p>
            )}
          </fieldset>

          <div className="grid gap-2">
            <Label htmlFor="ag-first">Primeira consulta deste paciente?</Label>
            <select
              id="ag-first"
              value={firstVisit}
              disabled={!canEdit}
              onChange={(e) => setFirstVisit(e.target.value as "" | "yes" | "no")}
              className="h-9 rounded-lg border border-border bg-muted px-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50"
            >
              <option value="">Automático (sim, se nunca foi atendido pelo CRM)</option>
              <option value="yes">Sim, é a primeira</option>
              <option value="no">Não, já é paciente</option>
            </select>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="ag-notes">Observações</Label>
            <Textarea
              id="ag-notes"
              value={notes}
              disabled={!canEdit}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Visível só para a equipe"
            />
          </div>

          {canEdit && appointment && appointment.contact_id &&
            (appointment.status === "scheduled" || appointment.status === "done") && (
              <div className="grid gap-2 rounded-md border border-border p-3">
                <p className="text-xs text-muted-foreground">
                  {appointment.status === "scheduled"
                    ? "Envia agora o lembrete pedindo a confirmação, sem esperar o horário automático."
                    : "Envia agora a pergunta de como foi a consulta, sem esperar o horário automático."}
                </p>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving || sendingNow !== null}
                    onClick={() =>
                      void sendNow(appointment.status === "scheduled" ? "reminder" : "followup")
                    }
                  >
                    {sendingNow
                      ? "Enviando…"
                      : appointment.status === "scheduled"
                        ? "Enviar lembrete agora"
                        : "Perguntar como foi agora"}
                  </Button>
                </div>
              </div>
            )}

          {appointment?.source === "ai" && (
            <p className="text-xs text-muted-foreground">
              Agendada pelo agente de IA na conversa do WhatsApp.
            </p>
          )}
        </div>

        {canEdit && (
          <DialogFooter className="gap-2 sm:justify-between">
            {appointment && appointment.status !== "cancelled" ? (
              <Button
                type="button"
                variant="ghost"
                className="text-red-500 hover:text-red-500"
                disabled={saving}
                onClick={cancelAppointment}
              >
                Cancelar consulta
              </Button>
            ) : (
              <span />
            )}
            <Button type="button" disabled={saving} onClick={save}>
              {saving ? "Salvando…" : "Salvar"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
