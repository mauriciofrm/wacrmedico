"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

interface GoogleState {
  available: boolean;
  enabled: boolean;
  calendar_id: string;
  title_mode: string;
  client_email: string;
  has_key: boolean;
  last_sync_at: string | null;
  last_error: string | null;
}

interface SyncResult {
  ok: boolean;
  skipped?: boolean;
  error?: string;
  created: number;
  updated: number;
  removed: number;
  blocked: number;
}

const selectClass =
  "h-8 rounded-lg border border-border bg-muted px-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-50";

function syncSummary(s: SyncResult): string {
  const sent = s.created + s.updated;
  return `${sent} ${sent === 1 ? "consulta enviada" : "consultas enviadas"} ao Google, ${s.blocked} ${s.blocked === 1 ? "horário bloqueado" : "horários bloqueados"} por compromissos dela.`;
}

/**
 * Two-way link with the doctor's Google Calendar. Lives inside the
 * schedule dialog but saves on its own: it talks to its own API route
 * (the key must never pass through the browser's database client).
 */
export function GoogleCalendarSection({
  open,
  onChanged,
}: {
  open: boolean;
  onChanged: () => void;
}) {
  const [state, setState] = useState<GoogleState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [calendarId, setCalendarId] = useState("");
  const [titleMode, setTitleMode] = useState("first_name");
  const [keyJson, setKeyJson] = useState("");
  const [keyFileName, setKeyFileName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/agenda/google").catch(() => null);
    if (!res || !res.ok) return;
    const data = (await res.json()) as GoogleState;
    setState(data);
    if (!data.available) return;
    setEnabled(data.enabled);
    setCalendarId(data.calendar_id);
    setTitleMode(data.title_mode);
    setKeyJson("");
    setKeyFileName("");
  }, []);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [open, load]);

  async function pickKey(file: File | undefined) {
    if (!file) return;
    if (file.size > 20_000) {
      toast.error("Esse arquivo é grande demais para ser a chave do Google.");
      return;
    }
    setKeyJson(await file.text());
    setKeyFileName(file.name);
  }

  async function save() {
    setBusy(true);
    const res = await fetch("/api/agenda/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled,
        calendar_id: calendarId,
        title_mode: titleMode,
        ...(keyJson ? { key_json: keyJson } : {}),
      }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    setBusy(false);
    if (!res || !res.ok) {
      toast.error(data?.error ?? "Não foi possível salvar a ligação com o Google.");
      return;
    }
    const sync = data?.sync as SyncResult | undefined;
    if (!enabled) toast.success("Ligação com o Google desligada.");
    else if (sync && !sync.ok) toast.error(sync.error ?? "A sincronização falhou.");
    else toast.success(sync ? `Ligação ativa. ${syncSummary(sync)}` : "Ligação salva.");
    await load();
    onChanged();
  }

  async function syncNow() {
    setBusy(true);
    const res = await fetch("/api/agenda/google/sync", { method: "POST" }).catch(() => null);
    const data = res ? ((await res.json().catch(() => null)) as SyncResult | null) : null;
    setBusy(false);
    if (!res || !res.ok || !data) toast.error("Não foi possível sincronizar agora.");
    else if (data.skipped) toast.error("Salve a ligação antes de sincronizar.");
    else if (!data.ok) toast.error(data.error ?? "A sincronização falhou.");
    else toast.success(syncSummary(data));
    await load();
    onChanged();
  }

  if (!state) return null;

  const serviceEmail = state.client_email;

  return (
    <section className="grid gap-3 border-t border-border pt-4">
      <label className="flex items-start gap-3">
        <Switch
          className="mt-0.5"
          checked={enabled}
          disabled={!state.available}
          onCheckedChange={(v) => setEnabled(Boolean(v))}
        />
        <span>
          <span className="block text-sm font-semibold text-foreground">Ligar com o Google Agenda</span>
          <span className="block text-xs text-muted-foreground">
            As consultas marcadas aqui aparecem na agenda do Google da médica. O que ela
            marcar no Google como ocupado fecha o mesmo horário aqui, e o agente de IA
            deixa de oferecer esse horário. Consultas devem ser alteradas sempre por
            aqui: uma consulta mexida no Google volta ao que está no CRM.
          </span>
        </span>
      </label>

      {!state.available && (
        <p className="text-xs text-muted-foreground">
          Falta executar o arquivo google-agenda.sql no SQL Editor do Supabase.
        </p>
      )}

      {state.available && (enabled || state.has_key) && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="google-key">Chave do Google (arquivo .json)</Label>
            <Input
              id="google-key"
              type="file"
              accept=".json,application/json"
              onChange={(e) => void pickKey(e.target.files?.[0])}
            />
            <p className="text-xs text-muted-foreground">
              {keyFileName
                ? `Arquivo escolhido: ${keyFileName}. Clique em Salvar ligação.`
                : state.has_key
                  ? "Já existe uma chave guardada. Envie outro arquivo só para trocar."
                  : "É o arquivo baixado ao criar a conta de serviço no Google Cloud."}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="google-calendar">E-mail da agenda do Google</Label>
            <Input
              id="google-calendar"
              value={calendarId}
              onChange={(e) => setCalendarId(e.target.value)}
              placeholder="Ex.: nome@gmail.com"
            />
            <p className="text-xs text-muted-foreground">
              Para a agenda principal, é o próprio e-mail da conta Google da médica.
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="google-title">Nome que aparece no evento</Label>
            <select
              id="google-title"
              className={selectClass}
              value={titleMode}
              onChange={(e) => setTitleMode(e.target.value)}
            >
              <option value="generic">Só &quot;Consulta&quot;</option>
              <option value="first_name">Consulta e o primeiro nome</option>
              <option value="full_name">Consulta e o nome completo</option>
            </select>
            <p className="text-xs text-muted-foreground">
              O nome vai para o Google e pode aparecer na tela bloqueada do celular.
            </p>
          </div>
          <div className="grid content-start gap-2 text-xs text-muted-foreground">
            {serviceEmail && (
              <p>
                A agenda precisa estar compartilhada com{" "}
                <span className="break-all font-medium text-foreground">{serviceEmail}</span>,
                com a permissão &quot;Fazer alterações e ver todos os detalhes dos eventos&quot;.
              </p>
            )}
            {state.last_sync_at && (
              <p>
                Última sincronização:{" "}
                {new Date(state.last_sync_at).toLocaleString("pt-BR", {
                  day: "2-digit",
                  month: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                . A agenda é conferida a cada 5 minutos.
              </p>
            )}
            {state.last_error && <p className="text-destructive">{state.last_error}</p>}
          </div>
        </div>
      )}

      {state.available && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={save}>
            {busy ? "Aguarde…" : "Salvar ligação com o Google"}
          </Button>
          {state.enabled && (
            <Button type="button" variant="ghost" disabled={busy} onClick={syncNow}>
              Sincronizar agora
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
