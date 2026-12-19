"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MOVE_EVENTS, cleanPipelineMoves } from "@/lib/pipelines/attempts";

const SETUP_HINT =
  "Falta executar o arquivo funil-conforme-consulta.sql no SQL Editor do Supabase.";

interface StageOption {
  id: string;
  label: string;
}

/**
 * Which pipeline stage a lead's card goes to when their appointment is
 * booked, confirmed, done, missed or cancelled. The move itself is a
 * database trigger, so it happens whoever changes the appointment —
 * the team, the AI agent or the reminder flow.
 */
export function PipelineMovesSection({ open }: { open: boolean }) {
  const supabase = useMemo(() => createClient(), []);
  const { accountId } = useAuth();
  const [stages, setStages] = useState<StageOption[]>([]);
  const [moves, setMoves] = useState<Record<string, string>>({});
  const [available, setAvailable] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const [settings, pipelines, stageRows] = await Promise.all([
      supabase
        .from("agenda_settings")
        .select("pipeline_moves")
        .eq("account_id", accountId)
        .maybeSingle(),
      supabase.from("pipelines").select("id, name").order("created_at"),
      supabase.from("pipeline_stages").select("id, name, pipeline_id, position").order("position"),
    ]);
    const several = (pipelines.data ?? []).length > 1;
    const options: StageOption[] = [];
    for (const pipeline of pipelines.data ?? []) {
      for (const stage of stageRows.data ?? []) {
        if (stage.pipeline_id !== pipeline.id) continue;
        options.push({
          id: stage.id as string,
          label: several ? `${pipeline.name} › ${stage.name}` : (stage.name as string),
        });
      }
    }
    setStages(options);
    // A missing column is an error here: the SQL file was not run yet.
    setAvailable(!settings.error);
    setMoves(cleanPipelineMoves(settings.data?.pipeline_moves));
    setLoaded(true);
  }, [supabase, accountId]);

  useEffect(() => {
    if (!open) return;
    // Loading on open is the point of this effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [open, load]);

  async function save() {
    if (!accountId) return;
    setBusy(true);
    const { error } = await supabase
      .from("agenda_settings")
      .upsert(
        { account_id: accountId, pipeline_moves: cleanPipelineMoves(moves) },
        { onConflict: "account_id" },
      );
    setBusy(false);
    if (error) {
      toast.error(error.code === "PGRST204" ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    toast.success("Regras do funil salvas.");
  }

  if (!loaded) return null;

  return (
    <section className="grid gap-3 border-t border-border pt-4">
      <div>
        <p className="text-sm font-semibold text-foreground">
          Mover o card no funil conforme a consulta
        </p>
        <p className="text-xs text-muted-foreground">
          Escolha para qual etapa o card do paciente vai em cada situação. Vale para
          consultas marcadas pela equipe e pelo agente de IA. Só move um card que já
          existe e está em aberto; nenhum card é criado. Deixe em “Não mover” o que não
          quiser automatizar.
        </p>
      </div>

      {!available ? (
        <p className="text-xs text-muted-foreground">{SETUP_HINT}</p>
      ) : stages.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Ainda não há funil com etapas. Crie um em Funis para usar esta opção.
        </p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {MOVE_EVENTS.map((event) => (
              <div key={event.status} className="grid gap-2">
                <Label htmlFor={`ag-move-${event.status}`}>{event.label}</Label>
                <select
                  id={`ag-move-${event.status}`}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                  value={moves[event.status] ?? ""}
                  disabled={busy}
                  onChange={(e) =>
                    setMoves((m) => ({ ...m, [event.status]: e.target.value }))
                  }
                >
                  <option value="">Não mover</option>
                  {stages.map((stage) => (
                    <option key={stage.id} value={stage.id}>
                      {stage.label}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-muted-foreground">Quando: {event.hint}.</p>
              </div>
            ))}
          </div>
          <div>
            <Button type="button" variant="outline" disabled={busy} onClick={save}>
              {busy ? "Salvando…" : "Salvar regras do funil"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
