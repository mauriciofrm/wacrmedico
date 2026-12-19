"use client";

import { useEffect, useState } from "react";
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
import { Switch } from "@/components/ui/switch";
import { GoogleCalendarSection } from "./google-calendar-section";
import { PipelineMovesSection } from "./pipeline-moves-section";
import {
  brazilHolidays,
  REVIEW_MESSAGES_MAX,
  REVIEW_MESSAGE_MAX_CHARS,
  followupToRow,
  reviewMessagesToRow,
  isTime,
  settingsToRow,
  toMinutes,
  type AgendaSettings,
  type DayHours,
} from "@/lib/agenda/slots";

const WEEKDAY_NAMES = [
  "Domingo",
  "Segunda",
  "Terça",
  "Quarta",
  "Quinta",
  "Sexta",
  "Sábado",
];
// Monday first — the working week reads top to bottom.
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const SLOT_OPTIONS = [20, 30, 40, 45, 50, 60, 90, 120];

const selectClass =
  "h-8 rounded-lg border border-border bg-muted px-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50";
const timeClass = "h-8 w-[6.5rem] px-2 text-sm";

interface ScheduleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AgendaSettings;
  /** Year shown on the calendar — the holiday shortcut targets it. */
  year: number;
  onSaved: () => void;
}

export function ScheduleDialog({
  open,
  onOpenChange,
  settings,
  year,
  onSaved,
}: ScheduleDialogProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [draft, setDraft] = useState<AgendaSettings>(settings);
  const [locationsText, setLocationsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [blocking, setBlocking] = useState(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return;
    setDraft(settings);
    setLocationsText(settings.locations.join(", "));
  }, [open, settings]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function setDay(weekday: number, patch: Partial<DayHours>) {
    setDraft((d) => ({
      ...d,
      weekly: {
        ...d.weekly,
        [String(weekday)]: { ...d.weekly[String(weekday)], ...patch },
      },
    }));
  }

  const locations = locationsText
    .split(",")
    .map((l) => l.trim())
    .filter(Boolean);

  async function save() {
    if (!accountId) return;
    for (const wd of WEEKDAY_ORDER) {
      const h = draft.weekly[String(wd)];
      if (!h.enabled) continue;
      if (!isTime(h.start) || !isTime(h.end) || toMinutes(h.end) <= toMinutes(h.start)) {
        toast.error(`${WEEKDAY_NAMES[wd]}: o fim precisa ser depois do início.`);
        return;
      }
      const hasBreak = h.breakStart || h.breakEnd;
      if (
        hasBreak &&
        (!isTime(h.breakStart) ||
          !isTime(h.breakEnd) ||
          toMinutes(h.breakEnd) <= toMinutes(h.breakStart))
      ) {
        toast.error(`${WEEKDAY_NAMES[wd]}: confira o horário do intervalo.`);
        return;
      }
    }
    if (locations.length === 0) {
      toast.error("Informe pelo menos um tipo de atendimento.");
      return;
    }
    // A weekday pinned to a location that was just removed falls back to "any".
    const weekly = Object.fromEntries(
      Object.entries(draft.weekly).map(([k, h]) => [
        k,
        { ...h, location: locations.includes(h.location) ? h.location : "" },
      ]),
    );
    setSaving(true);
    const row: Record<string, unknown> = {
      account_id: accountId,
      ...settingsToRow({ ...draft, weekly, locations }),
    };
    let { error } = await supabase
      .from("agenda_settings")
      .upsert(row, { onConflict: "account_id" });
    // A database that has not run pos-consulta-receitas.sql yet lacks
    // the follow-up columns: save everything else instead of nothing.
    let followupSkipped = false;
    // Same for a database without modelos-de-mensagens.sql: drop only
    // the clinic-written texts first.
    let reviewTextsSkipped = false;
    if (error?.code === "PGRST204") {
      for (const key of Object.keys(reviewMessagesToRow(draft))) delete row[key];
      ({ error } = await supabase
        .from("agenda_settings")
        .upsert(row, { onConflict: "account_id" }));
      reviewTextsSkipped =
        !error &&
        [...draft.reviewMessages, ...draft.reminderMessages, ...draft.followupMessages].some(
          (m) => m.trim(),
        );
    }
    if (error?.code === "PGRST204") {
      for (const key of Object.keys(followupToRow(draft))) delete row[key];
      ({ error } = await supabase
        .from("agenda_settings")
        .upsert(row, { onConflict: "account_id" }));
      followupSkipped = !error;
    }
    setSaving(false);
    if (reviewTextsSkipped) {
      toast.warning(
        "Tudo salvo, menos as mensagens escritas por você. Falta executar o arquivo modelos-de-mensagens.sql no SQL Editor do Supabase.",
      );
      onOpenChange(false);
      onSaved();
      return;
    }
    if (followupSkipped && (draft.followupEnabled || draft.reviewLink.trim())) {
      toast.warning(
        "Horários salvos, mas o pós-consulta não. Falta executar o arquivo pos-consulta-receitas.sql no SQL Editor do Supabase.",
      );
      onOpenChange(false);
      onSaved();
      return;
    }
    if (error) {
      toast.error(
        error.code === "PGRST204"
          ? "Falta executar o arquivo consultorio-setup.sql no SQL Editor do Supabase."
          : `Não foi possível salvar: ${error.message}`,
      );
      return;
    }
    toast.success("Horários de atendimento salvos.");
    onOpenChange(false);
    onSaved();
  }

  async function blockHolidays() {
    if (!accountId) return;
    const holidays = brazilHolidays(year);
    setBlocking(true);
    // ignoreDuplicates: a day someone already blocked or opened by hand
    // keeps its own setting.
    const { error } = await supabase.from("agenda_day_overrides").upsert(
      holidays.map((h) => ({
        account_id: accountId,
        day: h.day,
        is_open: false,
        reason: h.name,
      })),
      { onConflict: "account_id,day", ignoreDuplicates: true },
    );
    setBlocking(false);
    if (error) {
      toast.error(`Não foi possível bloquear os feriados: ${error.message}`);
      return;
    }
    toast.success(`Feriados nacionais de ${year} bloqueados (${holidays.length} dias).`);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Horários de atendimento</DialogTitle>
        </DialogHeader>

        <div className="grid gap-6">
          <section className="grid gap-2">
            <div className="hidden grid-cols-[7.5rem_1fr_1fr_9rem] items-center gap-3 text-xs text-muted-foreground sm:grid">
              <span>Dia</span>
              <span>Atende das / até</span>
              <span>Intervalo (opcional)</span>
              <span>Local fixo no dia</span>
            </div>
            {WEEKDAY_ORDER.map((wd) => {
              const h = draft.weekly[String(wd)];
              return (
                <div
                  key={wd}
                  className="grid grid-cols-1 items-center gap-3 border-t border-border pt-2 sm:grid-cols-[7.5rem_1fr_1fr_9rem]"
                >
                  <label className="flex items-center gap-2 text-sm text-foreground">
                    <Switch
                      checked={h.enabled}
                      onCheckedChange={(v) => setDay(wd, { enabled: Boolean(v) })}
                    />
                    {WEEKDAY_NAMES[wd]}
                  </label>
                  {h.enabled ? (
                    <>
                      <div className="flex items-center gap-2">
                        <Input
                          type="time"
                          aria-label={`${WEEKDAY_NAMES[wd]}: início`}
                          value={h.start}
                          onChange={(e) => setDay(wd, { start: e.target.value })}
                          className={timeClass}
                        />
                        <span className="text-xs text-muted-foreground">até</span>
                        <Input
                          type="time"
                          aria-label={`${WEEKDAY_NAMES[wd]}: fim`}
                          value={h.end}
                          onChange={(e) => setDay(wd, { end: e.target.value })}
                          className={timeClass}
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <Input
                          type="time"
                          aria-label={`${WEEKDAY_NAMES[wd]}: início do intervalo`}
                          value={h.breakStart}
                          onChange={(e) => setDay(wd, { breakStart: e.target.value })}
                          className={timeClass}
                        />
                        <span className="text-xs text-muted-foreground">até</span>
                        <Input
                          type="time"
                          aria-label={`${WEEKDAY_NAMES[wd]}: fim do intervalo`}
                          value={h.breakEnd}
                          onChange={(e) => setDay(wd, { breakEnd: e.target.value })}
                          className={timeClass}
                        />
                      </div>
                      <select
                        aria-label={`${WEEKDAY_NAMES[wd]}: local`}
                        value={locations.includes(h.location) ? h.location : ""}
                        onChange={(e) => setDay(wd, { location: e.target.value })}
                        className={selectClass}
                      >
                        <option value="">Qualquer</option>
                        {locations.map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <span className="text-sm text-muted-foreground sm:col-span-3">
                      Não atende
                    </span>
                  )}
                </div>
              );
            })}
          </section>

          <section className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="ag-slot">Duração de cada consulta</Label>
              <select
                id="ag-slot"
                value={draft.slotMinutes}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, slotMinutes: Number(e.target.value) }))
                }
                className={`${selectClass} h-9`}
              >
                {SLOT_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m} minutos
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ag-locs">Tipos de atendimento</Label>
              <Input
                id="ag-locs"
                value={locationsText}
                onChange={(e) => setLocationsText(e.target.value)}
                placeholder="Contagem, Belo Horizonte, Online"
              />
              <p className="text-xs text-muted-foreground">Separe por vírgula.</p>
            </div>
          </section>

          <section className="grid gap-3 border-t border-border pt-4">
            <label className="flex items-start gap-3">
              <Switch
                className="mt-0.5"
                checked={draft.aiBookingEnabled}
                onCheckedChange={(v) =>
                  setDraft((d) => ({ ...d, aiBookingEnabled: Boolean(v) }))
                }
              />
              <span>
                <span className="block text-sm font-semibold text-foreground">
                  Agente de IA pode agendar consultas sozinho
                </span>
                <span className="block text-xs text-muted-foreground">
                  Ele oferece só os horários livres desta agenda e grava a consulta
                  quando o paciente escolhe. Vale apenas com a resposta automática
                  ligada em Agentes de IA.
                </span>
              </span>
            </label>
            {draft.aiBookingEnabled && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="ag-ahead">Oferecer horários até quantos dias à frente</Label>
                  <Input
                    id="ag-ahead"
                    type="number"
                    min={1}
                    max={60}
                    value={draft.aiDaysAhead}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        aiDaysAhead: Math.min(60, Math.max(1, Number(e.target.value) || 1)),
                      }))
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="ag-notice">Antecedência mínima, em horas</Label>
                  <Input
                    id="ag-notice"
                    type="number"
                    min={0}
                    max={168}
                    value={draft.aiMinNoticeHours}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        aiMinNoticeHours: Math.min(168, Math.max(0, Number(e.target.value) || 0)),
                      }))
                    }
                  />
                </div>
              </div>
            )}
          </section>

          <section className="grid gap-3 border-t border-border pt-4">
            <label className="flex items-start gap-3">
              <Switch
                className="mt-0.5"
                checked={draft.reminderEnabled}
                onCheckedChange={(v) =>
                  setDraft((d) => ({ ...d, reminderEnabled: Boolean(v) }))
                }
              />
              <span>
                <span className="block text-sm font-semibold text-foreground">
                  Enviar lembrete da consulta pelo WhatsApp
                </span>
                <span className="block text-xs text-muted-foreground">
                  O agente de IA pergunta se o paciente confirma a presença e marca a
                  consulta como confirmada quando ele responde que sim. Enviado entre 8h
                  e 20h, só para consultas vinculadas a um paciente do cadastro. Funciona
                  mesmo com a resposta automática do agente desligada.
                </span>
              </span>
            </label>
            {draft.reminderEnabled && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="ag-rem-hours">Quantas horas antes da consulta</Label>
                  <Input
                    id="ag-rem-hours"
                    type="number"
                    min={1}
                    max={72}
                    value={draft.reminderHoursBefore}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        reminderHoursBefore: Math.min(72, Math.max(1, Number(e.target.value) || 1)),
                      }))
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="ag-rem-tpl">Nome do modelo aprovado na Meta (opcional)</Label>
                  <Input
                    id="ag-rem-tpl"
                    value={draft.reminderTemplateName}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, reminderTemplateName: e.target.value }))
                    }
                    placeholder="Ex.: lembrete_consulta"
                  />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  O WhatsApp só permite mensagem livre até 24 horas depois da última
                  mensagem do paciente. Fora desse prazo o lembrete precisa de um modelo
                  aprovado, com três variáveis no texto: nome, data e horário. Sem modelo,
                  o lembrete aparece como pendência no Painel para a equipe enviar.
                </p>
                <div className="grid gap-3 sm:col-span-2">
                  <div>
                    <p className="text-sm text-foreground">
                      Mensagens de lembrete (opcional)
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Escreva até {REVIEW_MESSAGES_MAX} mensagens. Havendo mais de uma, elas
                      se alternam entre os pacientes. São enviadas como estão escritas, com
                      as quebras de linha, e *asteriscos* viram negrito no WhatsApp. Use{" "}
                      {"{nome}"}, {"{data}"}, {"{hora}"} e {"{local}"} onde esses dados devem
                      aparecer. Termine com uma pergunta de confirmação, porque é a resposta
                      do paciente que marca a consulta como confirmada. Estas mensagens valem
                      dentro das 24 horas; fora delas vai o modelo aprovado na Meta. Sem
                      nenhuma mensagem aqui, vai o lembrete padrão.
                    </p>
                  </div>
                  {Array.from({ length: REVIEW_MESSAGES_MAX }, (_, i) => (
                    <div key={i} className="grid gap-2">
                      <Label htmlFor={`ag-rem-msg-${i}`}>Mensagem {i + 1}</Label>
                      <textarea
                        id={`ag-rem-msg-${i}`}
                        rows={4}
                        maxLength={REVIEW_MESSAGE_MAX_CHARS}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                        value={draft.reminderMessages[i] ?? ""}
                        onChange={(e) =>
                          setDraft((d) => {
                            const next = Array.from(
                              { length: REVIEW_MESSAGES_MAX },
                              (_, j) => d.reminderMessages[j] ?? "",
                            );
                            next[i] = e.target.value;
                            return { ...d, reminderMessages: next };
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="grid gap-3 border-t border-border pt-4">
            <label className="flex items-start gap-3">
              <Switch
                className="mt-0.5"
                checked={draft.followupEnabled}
                onCheckedChange={(v) =>
                  setDraft((d) => ({ ...d, followupEnabled: Boolean(v) }))
                }
              />
              <span>
                <span className="block text-sm font-semibold text-foreground">
                  Perguntar como foi a consulta pelo WhatsApp
                </span>
                <span className="block text-xs text-muted-foreground">
                  Depois que a consulta é marcada como realizada, o agente de IA pergunta
                  como foi o atendimento. Se o paciente gostou, o agente envia o link de
                  avaliação e convida para marcar o retorno. Se não gostou, a conversa vai
                  para a equipe. Cada paciente recebe no máximo uma pergunta a cada 30 dias.
                  Funciona mesmo com a resposta automática do agente desligada.
                </span>
              </span>
            </label>
            {draft.followupEnabled && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="ag-fu-hours">Quantas horas depois da consulta</Label>
                  <Input
                    id="ag-fu-hours"
                    type="number"
                    min={1}
                    max={24}
                    value={draft.followupHoursAfter}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        followupHoursAfter: Math.min(24, Math.max(1, Number(e.target.value) || 1)),
                      }))
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="ag-fu-tpl">Nome do modelo aprovado na Meta (opcional)</Label>
                  <Input
                    id="ag-fu-tpl"
                    value={draft.followupTemplateName}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, followupTemplateName: e.target.value }))
                    }
                    placeholder="Ex.: pos_consulta"
                  />
                </div>
                <div className="grid gap-2 sm:col-span-2">
                  <Label htmlFor="ag-fu-link">Link de avaliação no Google (opcional)</Label>
                  <Input
                    id="ag-fu-link"
                    type="url"
                    value={draft.reviewLink}
                    onChange={(e) => setDraft((d) => ({ ...d, reviewLink: e.target.value }))}
                    placeholder="https://g.page/r/.../review"
                  />
                </div>
                <div className="grid gap-3 sm:col-span-2">
                  <div>
                    <p className="text-sm text-foreground">
                      Mensagens perguntando como foi a consulta (opcional)
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Escreva até {REVIEW_MESSAGES_MAX} mensagens. Havendo mais de uma, elas
                      se alternam entre os pacientes. São enviadas como estão escritas, com
                      as quebras de linha, e *asteriscos* viram negrito. Use {"{nome}"} onde
                      deve aparecer o primeiro nome. Termine com a pergunta, porque é a
                      resposta do paciente que decide se ele recebe o pedido de avaliação.
                      Estas mensagens valem dentro das 24 horas; fora delas vai o modelo
                      aprovado na Meta. Sem nenhuma mensagem aqui, vai a pergunta padrão.
                    </p>
                  </div>
                  {Array.from({ length: REVIEW_MESSAGES_MAX }, (_, i) => (
                    <div key={i} className="grid gap-2">
                      <Label htmlFor={`ag-fu-q-${i}`}>Mensagem {i + 1}</Label>
                      <textarea
                        id={`ag-fu-q-${i}`}
                        rows={4}
                        maxLength={REVIEW_MESSAGE_MAX_CHARS}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                        value={draft.followupMessages[i] ?? ""}
                        onChange={(e) =>
                          setDraft((d) => {
                            const next = Array.from(
                              { length: REVIEW_MESSAGES_MAX },
                              (_, j) => d.followupMessages[j] ?? "",
                            );
                            next[i] = e.target.value;
                            return { ...d, followupMessages: next };
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
                <div className="grid gap-3 sm:col-span-2">
                  <div>
                    <p className="text-sm text-foreground">
                      Mensagens pedindo a avaliação (opcional)
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Escreva até {REVIEW_MESSAGES_MAX} mensagens. Quando o paciente diz que
                      gostou, o agente agradece e envia uma delas em seguida, exatamente como
                      está escrita, com as quebras de linha. Havendo mais de uma, elas se
                      alternam. Para negrito no WhatsApp, coloque o trecho entre asteriscos:
                      *assim*. Use {"{nome}"} onde
                      deve aparecer o primeiro nome do paciente. O link de avaliação entra no lugar de {"{link}"} ou, se você
                      não usar {"{link}"}, em uma linha no final. Sem nenhuma mensagem aqui,
                      o agente escreve o convite com as próprias palavras.
                    </p>
                  </div>
                  {Array.from({ length: REVIEW_MESSAGES_MAX }, (_, i) => (
                    <div key={i} className="grid gap-2">
                      <Label htmlFor={`ag-fu-msg-${i}`}>Mensagem {i + 1}</Label>
                      <textarea
                        id={`ag-fu-msg-${i}`}
                        rows={5}
                        maxLength={REVIEW_MESSAGE_MAX_CHARS}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                        value={draft.reviewMessages[i] ?? ""}
                        onChange={(e) =>
                          setDraft((d) => {
                            const next = Array.from(
                              { length: REVIEW_MESSAGES_MAX },
                              (_, j) => d.reviewMessages[j] ?? "",
                            );
                            next[i] = e.target.value;
                            return { ...d, reviewMessages: next };
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  Fora das 24 horas desde a última mensagem do paciente, a pergunta precisa
                  de um modelo aprovado com uma variável no texto: o nome. Sem modelo, ela
                  só sai para quem conversou com o consultório nas últimas 24 horas.
                </p>
              </div>
            )}
          </section>

          <PipelineMovesSection open={open} />

          <GoogleCalendarSection open={open} onChanged={onSaved} />

          <section className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="text-sm text-muted-foreground">
              Feriados estaduais e municipais devem ser bloqueados direto no calendário.
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={blocking}
              onClick={blockHolidays}
            >
              {blocking ? "Bloqueando…" : `Bloquear feriados nacionais de ${year}`}
            </Button>
          </section>
        </div>

        <DialogFooter>
          <Button type="button" disabled={saving} onClick={save}>
            {saving ? "Salvando…" : "Salvar horários"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
