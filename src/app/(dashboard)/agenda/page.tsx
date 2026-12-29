"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AppointmentDialog } from "@/components/agenda/appointment-dialog";
import { ScheduleDialog } from "@/components/agenda/schedule-dialog";
import { STATUS_LABEL, type Appointment } from "@/components/agenda/types";
import { brazilHolidays, holidayOn } from "@/lib/agenda/holidays";
import { isFirstVisit, loadDoneVisits, type DoneVisit } from "@/lib/agenda/first-visit";
import {
  addDays,
  defaultSettings,
  isGoogleBlockReason,
  resolveDay,
  settingsFromRow,
  slotTimesForDay,
  utcToZoned,
  weekdayOf,
  zonedToUtc,
  type AgendaSettings,
  type DayOverride,
} from "@/lib/agenda/slots";

// The week reads Monday → Sunday.
const WEEK_HEADER = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function monthTitle(firstDay: string): string {
  const s = new Date(`${firstDay}T12:00:00Z`).toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function dayTitle(day: string): string {
  const s = new Date(`${day}T12:00:00Z`).toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** First day of the month `delta` months away from `firstDay`. */
function shiftMonth(firstDay: string, delta: number): string {
  const d = new Date(`${firstDay}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta, 1);
  return d.toISOString().slice(0, 10);
}

export default function AgendaPage() {
  const supabase = createClient();
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");

  const [settings, setSettings] = useState<AgendaSettings>(defaultSettings);
  const [settingsSaved, setSettingsSaved] = useState(true);
  const [overrides, setOverrides] = useState<DayOverride[]>([]);
  const [doneVisits, setDoneVisits] = useState<DoneVisit[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [blockedSlots, setBlockedSlots] = useState<
    { id: string; starts_at: string; reason: string | null }[]
  >([]);
  // Slot whose "block" form is open, and what is being typed in it.
  const [blockingTime, setBlockingTime] = useState<string | null>(null);
  const [slotReason, setSlotReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const tz = settings.timezone;
  const today = useMemo(() => utcToZoned(new Date(), tz).day, [tz]);
  const [monthStart, setMonthStart] = useState(() => `${today.slice(0, 7)}-01`);
  const [selectedDay, setSelectedDay] = useState(today);

  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [apptOpen, setApptOpen] = useState(false);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [newTime, setNewTime] = useState("");
  const [blockReason, setBlockReason] = useState("");
  const [busy, setBusy] = useState(false);

  // 6 full weeks starting on the Monday on/before the 1st.
  const gridDays = useMemo(() => {
    const first = addDays(monthStart, -((weekdayOf(monthStart) + 6) % 7));
    return Array.from({ length: 42 }, (_, i) => addDays(first, i));
  }, [monthStart]);
  const gridFirst = gridDays[0];
  const gridLast = gridDays[41];

  const load = useCallback(async () => {
    if (!accountId) return;
    const from = zonedToUtc(gridFirst, "00:00", tz).toISOString();
    const to = zonedToUtc(addDays(gridLast, 1), "00:00", tz).toISOString();
    const [s, o, a, b] = await Promise.all([
      supabase.from("agenda_settings").select("*").eq("account_id", accountId).maybeSingle(),
      supabase
        .from("agenda_day_overrides")
        .select("day, is_open, start_time, end_time, reason")
        .eq("account_id", accountId)
        .gte("day", gridFirst)
        .lte("day", gridLast),
      supabase
        .from("appointments")
        .select("*")
        .eq("account_id", accountId)
        .gte("starts_at", from)
        .lt("starts_at", to)
        .order("starts_at"),
      supabase
        .from("agenda_blocked_slots")
        .select("id, starts_at, reason")
        .eq("account_id", accountId)
        .gte("starts_at", from)
        .lt("starts_at", to),
    ]);
    const err = s.error ?? o.error ?? a.error;
    if (err) {
      setLoadError(err.message);
      setLoading(false);
      return;
    }
    setLoadError(null);
    setSettings(settingsFromRow(s.data));
    setSettingsSaved(Boolean(s.data));
    setOverrides((o.data ?? []) as DayOverride[]);
    setAppointments((a.data ?? []) as Appointment[]);
    void loadDoneVisits(
      supabase,
      accountId,
      ((a.data ?? []) as Appointment[]).map((x) => x.contact_id),
    ).then(setDoneVisits);
    // An error here means the blocked-slots table isn't there yet; the
    // rest of the agenda still works, so it is not a load failure.
    setBlockedSlots(b.error ? [] : (b.data ?? []));
    setLoading(false);
  }, [accountId, gridFirst, gridLast, supabase, tz]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Appointments grouped by the clinic-local calendar day.
  const byDay = useMemo(() => {
    const map = new Map<string, (Appointment & { time: string })[]>();
    for (const a of appointments) {
      const z = utcToZoned(a.starts_at, tz);
      const list = map.get(z.day) ?? [];
      list.push({ ...a, time: z.time });
      map.set(z.day, list);
    }
    return map;
  }, [appointments, tz]);

  const selected = resolveDay(selectedDay, settings, overrides);
  const selectedHoliday = holidayOn(selectedDay);
  const dayAppointments = byDay.get(selectedDay) ?? [];
  const live = dayAppointments.filter((a) => a.status !== "cancelled");
  const cancelled = dayAppointments.filter((a) => a.status === "cancelled");
  const slotTimes = slotTimesForDay(selectedDay, settings, overrides);

  // One row per slot, plus any live appointment booked off-grid.
  const blockedByTime = new Map<string, { id: string; reason: string | null }>();
  for (const b of blockedSlots) {
    const z = utcToZoned(b.starts_at, tz);
    if (z.day === selectedDay) blockedByTime.set(z.time, { id: b.id, reason: b.reason });
  }
  const rows = [...new Set([...slotTimes, ...live.map((a) => a.time)])]
    .sort()
    .map((time) => ({
      time,
      appointment: live.find((a) => a.time === time) ?? null,
      block: blockedByTime.get(time) ?? null,
    }));
  const freeCount = rows.filter((r) => !r.appointment && !r.block).length;
  const blockedCount = rows.filter((r) => !r.appointment && r.block).length;

  function goToMonth(firstDay: string) {
    setMonthStart(firstDay);
  }

  function selectDay(day: string) {
    setSelectedDay(day);
    setBlockReason("");
    setBlockingTime(null);
    if (day.slice(0, 7) !== monthStart.slice(0, 7)) setMonthStart(`${day.slice(0, 7)}-01`);
  }

  function openNew(time: string) {
    setEditing(null);
    setNewTime(time);
    setApptOpen(true);
  }

  function openEdit(a: Appointment) {
    setEditing(a);
    setApptOpen(true);
  }

  async function upsertOverride(row: Partial<DayOverride> & { is_open: boolean }) {
    if (!accountId) return;
    setBusy(true);
    const { error } = await supabase.from("agenda_day_overrides").upsert(
      {
        account_id: accountId,
        day: selectedDay,
        start_time: null,
        end_time: null,
        reason: null,
        ...row,
      },
      { onConflict: "account_id,day" },
    );
    setBusy(false);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    else await load();
  }

  async function removeOverride() {
    if (!accountId) return;
    setBusy(true);
    const { error } = await supabase
      .from("agenda_day_overrides")
      .delete()
      .eq("account_id", accountId)
      .eq("day", selectedDay);
    setBusy(false);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    else await load();
  }

  async function blockSlot(time: string) {
    if (!accountId) return;
    setBusy(true);
    const { error } = await supabase.from("agenda_blocked_slots").insert({
      account_id: accountId,
      starts_at: zonedToUtc(selectedDay, time, tz).toISOString(),
      reason: slotReason.trim() || null,
    });
    setBusy(false);
    setBlockingTime(null);
    setSlotReason("");
    if (error) {
      toast.error(
        error.code === "42P01" || error.code === "PGRST205"
          ? "Falta executar o arquivo agenda-bloqueio-horarios.sql no SQL Editor do Supabase."
          : `Não foi possível bloquear: ${error.message}`,
      );
    } else await load();
  }

  async function unblockSlot(id: string) {
    setBusy(true);
    const { error } = await supabase.from("agenda_blocked_slots").delete().eq("id", id);
    setBusy(false);
    if (error) toast.error(`Não foi possível liberar: ${error.message}`);
    else await load();
  }

  async function markDone(a: Appointment) {
    setBusy(true);
    const { error } = await supabase
      .from("appointments")
      .update({ status: "done" })
      .eq("id", a.id);
    setBusy(false);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    else await load();
  }

  /** Closes every national holiday still ahead in the year on screen. */
  async function closeHolidays() {
    if (!accountId) return;
    const year = Number(monthStart.slice(0, 4));
    const days = brazilHolidays(year).filter((h) => h.national && h.day >= today);
    if (days.length === 0) {
      toast.info(`Não há feriado nacional pela frente em ${year}.`);
      return;
    }
    setBusy(true);
    const first = days[0].day;
    const last = days[days.length - 1].day;
    const [existing, booked] = await Promise.all([
      supabase
        .from("agenda_day_overrides")
        .select("day")
        .eq("account_id", accountId)
        .gte("day", first)
        .lte("day", last),
      supabase
        .from("appointments")
        .select("starts_at")
        .eq("account_id", accountId)
        .in("status", ["scheduled", "confirmed"])
        .gte("starts_at", zonedToUtc(first, "00:00", tz).toISOString())
        .lt("starts_at", zonedToUtc(addDays(last, 1), "00:00", tz).toISOString()),
    ]);
    if (existing.error) {
      setBusy(false);
      toast.error(`Não foi possível salvar: ${existing.error.message}`);
      return;
    }
    // A day someone already decided on (blocked or opened) is left alone.
    const decided = new Set((existing.data ?? []).map((r) => r.day as string));
    const rows = days
      .filter((h) => !decided.has(h.day))
      .map((h) => ({
        account_id: accountId,
        day: h.day,
        is_open: false,
        start_time: null,
        end_time: null,
        reason: `Feriado: ${h.name}`,
      }));
    const { error } = rows.length
      ? await supabase.from("agenda_day_overrides").insert(rows)
      : { error: null };
    setBusy(false);
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    const holidayDays = new Set(days.map((h) => h.day));
    const withVisits = (booked.data ?? []).filter((b) =>
      holidayDays.has(utcToZoned(b.starts_at as string, tz).day),
    ).length;
    if (rows.length === 0) toast.info(`Os feriados nacionais de ${year} já estavam definidos.`);
    else toast.success(`${rows.length} ${rows.length === 1 ? "feriado fechado" : "feriados fechados"} em ${year}.`);
    if (withVisits > 0) {
      toast.warning(
        `${withVisits} consulta(s) já marcada(s) em feriado continuam na agenda: avise os pacientes.`,
      );
    }
    await load();
  }

  async function blockDay() {
    await upsertOverride({
      is_open: false,
      reason: blockReason.trim() || (selectedHoliday ? `Feriado: ${selectedHoliday.name}` : null),
    });
    setBlockReason("");
    if (live.length > 0) {
      toast.warning(
        `Dia bloqueado. Ele ainda tem ${live.length} consulta(s) marcada(s): avise os pacientes.`,
      );
    }
  }

  // What the weekly schedule alone says, ignoring any exception.
  const weeklyOpen = settings.weekly[String(weekdayOf(selectedDay))].enabled;

  if (loadError) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <h2 className="text-base font-semibold text-foreground">
          A agenda ainda não está pronta neste banco de dados
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Execute o arquivo <code>agenda-setup.sql</code> no SQL Editor do Supabase e
          recarregue esta página.
        </p>
        <p className="mt-3 text-xs text-muted-foreground">Detalhe técnico: {loadError}</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
      {/* Month */}
      <section className="rounded-2xl border-2 border-foreground/80 bg-card p-4">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Mês anterior"
              onClick={() => goToMonth(shiftMonth(monthStart, -1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <h2 className="min-w-48 text-center text-lg font-bold text-foreground">
              {monthTitle(monthStart)}
            </h2>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Próximo mês"
              onClick={() => goToMonth(shiftMonth(monthStart, 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button variant="outline" className="ml-2" onClick={() => selectDay(today)}>
              Hoje
            </Button>
          </div>
          {canEdit && (
            <Button variant="outline" onClick={() => setScheduleOpen(true)}>
              Configurações e Agentes
            </Button>
          )}
        </div>

        {!settingsSaved && !loading && (
          <p className="mb-3 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
            A agenda está com o horário padrão (segunda a sexta, 8h às 18h, consultas de
            1 hora). Ajuste em “Configurações e Agentes”.
          </p>
        )}

        <div className="grid grid-cols-7 text-center text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
          {WEEK_HEADER.map((w) => (
            <div key={w} className="pb-2">
              {w}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-2">
          {gridDays.map((day) => {
            const inMonth = day.slice(0, 7) === monthStart.slice(0, 7);
            const resolved = resolveDay(day, settings, overrides);
            const count = (byDay.get(day) ?? []).filter(
              (a) => a.status !== "cancelled",
            ).length;
            const isSelected = day === selectedDay;
            const blocked = !resolved.open && resolved.origin === "override";
            const holiday = holidayOn(day);
            return (
              <button
                key={day}
                type="button"
                onClick={() => selectDay(day)}
                aria-pressed={isSelected}
                className={cn(
                  "flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border-2 p-2 text-center transition-colors",
                  isSelected
                    ? "border-primary ring-2 ring-primary/40"
                    : "border-foreground/70",
                  // Days with appointments stand out in light green.
                  count > 0
                    ? "bg-emerald-500/15"
                    : isSelected
                      ? "bg-primary/10"
                      : resolved.open
                        ? "hover:bg-muted"
                        : "bg-muted/60",
                  !inMonth && "opacity-45",
                )}
              >
                <span
                  className={cn(
                    "text-lg font-bold tabular-nums",
                    day === today
                      ? "rounded-md bg-primary px-2 text-white"
                      : resolved.open
                        ? "text-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {Number(day.slice(8))}
                </span>
                {count > 0 && (
                  <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    {count} {count === 1 ? "consulta" : "consultas"}
                  </span>
                )}
                {holiday && (resolved.open || count > 0) && (
                  <span className="line-clamp-2 text-[11px] font-medium leading-tight text-amber-700 dark:text-amber-400">
                    {holiday.name}
                  </span>
                )}
                {count === 0 && !resolved.open && (
                  <span className="line-clamp-2 text-[11px] leading-tight text-muted-foreground">
                    {blocked ? resolved.reason || "Bloqueado" : "Fechado"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Day */}
      <section className="min-w-0 rounded-2xl border-2 border-foreground/80 bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            {selectedDay === today && (
              <span className="mb-1 inline-block rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white">
                HOJE
              </span>
            )}
            <h2 className="text-base font-semibold text-foreground">
              {dayTitle(selectedDay)}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {selected.open
                ? `${live.length} ${live.length === 1 ? "consulta" : "consultas"}, ${freeCount} ${freeCount === 1 ? "horário livre" : "horários livres"}${blockedCount > 0 ? `, ${blockedCount} ${blockedCount === 1 ? "bloqueado" : "bloqueados"}` : ""}`
                : selected.origin === "override"
                  ? `Dia bloqueado${selected.reason ? `: ${selected.reason}` : ""}`
                  : "Sem atendimento neste dia da semana"}
              {selected.open && selected.hours?.location
                ? ` · ${selected.hours.location}`
                : ""}
            </p>
            {selectedHoliday && selected.open && (
              <p className="mt-0.5 text-sm font-medium text-amber-700 dark:text-amber-400">
                {selectedHoliday.national ? "Feriado nacional" : "Ponto facultativo"}:{" "}
                {selectedHoliday.name}. A agenda está aberta neste dia.
              </p>
            )}
          </div>
          {canEdit && (
            <Button size="sm" onClick={() => openNew(rows.find((r) => !r.appointment && !r.block)?.time ?? "")}>
              <Plus className="h-4 w-4" />
              Nova consulta
            </Button>
          )}
        </div>

        <ul className="mt-4 divide-y divide-border">
          {rows.length === 0 && (
            <li className="py-6 text-center text-sm text-muted-foreground">
              Nenhum horário neste dia.
            </li>
          )}
          {rows.map(({ time, appointment, block }) => (
            <li
              key={time}
              className={cn(
                "flex items-center gap-3 py-2",
                // Booked slots stand out in green.
                appointment && "my-1 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-2",
              )}
            >
              <span className="w-12 shrink-0 text-sm font-semibold tabular-nums text-foreground">
                {time}
              </span>
              {appointment ? (
                <div className="flex min-w-0 flex-1 items-center gap-1">
                <button
                  type="button"
                  onClick={() => openEdit(appointment)}
                  className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-emerald-500/20"
                >
                  <span
                    className="min-w-0"
                    title={[
                      appointment.patient_name,
                      isFirstVisit(appointment, doneVisits) ? "Primeira consulta" : null,
                      appointment.location,
                      appointment.visit_type,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <span className="block truncate text-sm text-foreground">
                      {appointment.patient_name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[
                        isFirstVisit(appointment, doneVisits) ? "Primeira consulta" : null,
                        appointment.location,
                        appointment.visit_type,
                        appointment.source === "ai" ? "agendada pela IA" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Atendimento não informado"}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-xs",
                      appointment.status === "no_show"
                        ? "font-medium text-red-500"
                        : appointment.status === "confirmed"
                          ? "font-medium text-primary"
                          : "text-muted-foreground",
                    )}
                  >
                    {STATUS_LABEL[appointment.status]}
                  </span>
                </button>
                {canEdit &&
                  selectedDay <= today &&
                  (appointment.status === "scheduled" || appointment.status === "confirmed") && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={busy}
                      onClick={() => markDone(appointment)}
                    >
                      Marcar realizada
                    </Button>
                  )}
                </div>
              ) : block ? (
                <div className="flex min-w-0 flex-1 items-center justify-between gap-3 px-2">
                  {/* One line each; the full text shows on hover. */}
                  <span
                    className="min-w-0"
                    title={`${block.reason || "Bloqueado"} · ${
                      isGoogleBlockReason(block.reason)
                        ? "Compromisso na agenda do Google, sem consultas"
                        : "Sem consultas neste horário"
                    }`}
                  >
                    <span className="block truncate text-sm text-foreground">
                      {block.reason || "Bloqueado"}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {isGoogleBlockReason(block.reason)
                        ? "Compromisso na agenda do Google · sem consultas"
                        : block.reason
                          ? "Compromisso pessoal · sem consultas"
                          : "Sem consultas neste horário"}
                    </span>
                  </span>
                  {canEdit && !isGoogleBlockReason(block.reason) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => unblockSlot(block.id)}
                    >
                      Liberar
                    </Button>
                  )}
                </div>
              ) : blockingTime === time ? (
                <form
                  className="flex flex-1 items-center gap-2 px-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void blockSlot(time);
                  }}
                >
                  <Input
                    autoFocus
                    value={slotReason}
                    onChange={(e) => setSlotReason(e.target.value)}
                    placeholder="Compromisso (opcional): reunião, viagem…"
                    className="h-8"
                  />
                  <Button type="submit" size="sm" disabled={busy}>
                    Bloquear
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setBlockingTime(null)}
                  >
                    Voltar
                  </Button>
                </form>
              ) : (
                <div className="flex flex-1 items-center justify-between gap-3 px-2">
                  <span className="text-sm text-muted-foreground">Livre</span>
                  {canEdit && (
                    <span className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-muted-foreground"
                        disabled={busy}
                        onClick={() => {
                          setSlotReason("");
                          setBlockingTime(time);
                        }}
                      >
                        Bloquear
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => openNew(time)}>
                        Agendar
                      </Button>
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>

        {cancelled.length > 0 && (
          <div className="mt-4 border-t border-border pt-3">
            <h3 className="text-xs text-muted-foreground">Canceladas neste dia</h3>
            <ul className="mt-1">
              {cancelled.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => openEdit(a)}
                    className="w-full truncate rounded px-2 py-1 text-left text-sm text-muted-foreground line-through hover:bg-muted"
                  >
                    {a.time} {a.patient_name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {canEdit && (
          <div className="mt-4 grid gap-2 border-t border-border pt-4">
            <Button variant="ghost" size="sm" disabled={busy} onClick={closeHolidays}>
              Fechar os feriados nacionais de {monthStart.slice(0, 4)}
            </Button>
            {selected.open && selected.origin === "weekly" && (
              <>
                <Input
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  placeholder="Motivo do bloqueio (opcional): feriado, folga…"
                />
                <Button variant="outline" disabled={busy} onClick={blockDay}>
                  {selectedHoliday ? `Fechar este dia (${selectedHoliday.name})` : "Fechar este dia"}
                </Button>
              </>
            )}
            {!selected.open && selected.origin === "override" && (
              <Button variant="outline" disabled={busy} onClick={removeOverride}>
                {weeklyOpen ? "Liberar este dia" : "Remover bloqueio"}
              </Button>
            )}
            {!selected.open && selected.origin === "weekly" && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  upsertOverride({ is_open: true, start_time: "08:00", end_time: "12:00" })
                }
              >
                Abrir este dia para atendimento
              </Button>
            )}
            {selected.open && selected.origin === "override" && selected.hours && (
              <>
                <p className="text-sm text-muted-foreground">
                  Dia aberto como exceção. Horário de atendimento:
                </p>
                <div className="flex items-center gap-2">
                  <Input
                    type="time"
                    aria-label="Início do atendimento"
                    defaultValue={selected.hours.start}
                    key={`s-${selectedDay}-${selected.hours.start}`}
                    onBlur={(e) =>
                      e.target.value &&
                      e.target.value !== selected.hours?.start &&
                      upsertOverride({
                        is_open: true,
                        start_time: e.target.value,
                        end_time: selected.hours?.end ?? "12:00",
                      })
                    }
                  />
                  <span className="text-xs text-muted-foreground">até</span>
                  <Input
                    type="time"
                    aria-label="Fim do atendimento"
                    defaultValue={selected.hours.end}
                    key={`e-${selectedDay}-${selected.hours.end}`}
                    onBlur={(e) =>
                      e.target.value &&
                      e.target.value !== selected.hours?.end &&
                      upsertOverride({
                        is_open: true,
                        start_time: selected.hours?.start ?? "08:00",
                        end_time: e.target.value,
                      })
                    }
                  />
                </div>
                <Button variant="outline" disabled={busy} onClick={removeOverride}>
                  {weeklyOpen ? "Voltar ao horário normal" : "Fechar este dia"}
                </Button>
              </>
            )}
          </div>
        )}
      </section>

      <AppointmentDialog
        open={apptOpen}
        onOpenChange={setApptOpen}
        settings={settings}
        appointment={editing}
        defaultDay={selectedDay}
        defaultTime={newTime}
        defaultLocation={selected.hours?.location ?? ""}
        canEdit={canEdit}
        onSaved={load}
      />
      <ScheduleDialog
        open={scheduleOpen}
        onOpenChange={setScheduleOpen}
        settings={settings}
        year={Number(monthStart.slice(0, 4))}
        onSaved={load}
      />
    </div>
  );
}
