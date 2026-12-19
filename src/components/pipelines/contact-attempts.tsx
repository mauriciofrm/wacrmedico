"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Plus, Undo2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import type { Deal, PipelineStage } from "@/types";
import { DealCard } from "./deal-card";
import {
  ATTEMPT_COLUMNS,
  CHANNEL_LABEL,
  attemptBucket,
  attemptLine,
  chunk,
  summarizeAttempts,
  type AttemptBucket,
  type AttemptChannel,
  type AttemptRow,
  type AttemptSummary,
} from "@/lib/pipelines/attempts";

const SETUP_HINT =
  "Falta executar o arquivo tentativas-de-contato.sql no SQL Editor do Supabase.";

export interface ContactAttempts {
  /** False when the database has no attempts table yet. */
  available: boolean;
  summaries: Map<string, AttemptSummary>;
  /** Latest message received from each contact, by contact id. */
  lastInbound: Map<string, string>;
  add: (deal: Deal, channel: AttemptChannel) => Promise<void>;
  undoLast: (deal: Deal) => Promise<void>;
}

/** Loads and records the contact attempts of the deals on screen. */
export function useContactAttempts(deals: Deal[]): ContactAttempts {
  const supabase = useMemo(() => createClient(), []);
  const { accountId, user } = useAuth();
  const [rows, setRows] = useState<AttemptRow[]>([]);
  const [lastInbound, setLastInbound] = useState<Map<string, string>>(new Map());
  const [available, setAvailable] = useState(true);

  const dealKey = deals.map((d) => d.id).join(",");
  const contactKey = deals
    .map((d) => d.contact_id)
    .filter(Boolean)
    .join(",");

  useEffect(() => {
    let cancelled = false;
    const dealIds = dealKey ? dealKey.split(",") : [];
    const contactIds = contactKey ? Array.from(new Set(contactKey.split(","))) : [];
    (async () => {
      const found: AttemptRow[] = [];
      let ok = true;
      for (const ids of chunk(dealIds, 100)) {
        const { data, error } = await supabase
          .from("deal_contact_attempts")
          .select("id, deal_id, channel, made_by, created_at")
          .in("deal_id", ids);
        if (error) {
          ok = false;
          break;
        }
        found.push(...((data ?? []) as AttemptRow[]));
      }
      const inbound = new Map<string, string>();
      for (const ids of chunk(contactIds, 100)) {
        const { data } = await supabase
          .from("conversations")
          .select("contact_id, last_inbound_at")
          .in("contact_id", ids)
          .not("last_inbound_at", "is", null);
        for (const c of data ?? []) {
          const id = c.contact_id as string;
          const at = c.last_inbound_at as string;
          if (!inbound.has(id) || at > inbound.get(id)!) inbound.set(id, at);
        }
      }
      if (cancelled) return;
      setAvailable(ok);
      setRows(ok ? found : []);
      setLastInbound(inbound);
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, dealKey, contactKey]);

  const summaries = useMemo(() => summarizeAttempts(rows), [rows]);

  const add = useCallback(
    async (deal: Deal, channel: AttemptChannel) => {
      if (!accountId) return;
      const { data, error } = await supabase
        .from("deal_contact_attempts")
        .insert({
          account_id: accountId,
          deal_id: deal.id,
          channel,
          made_by: "equipe",
          user_id: user?.id ?? null,
        })
        .select("id, deal_id, channel, made_by, created_at")
        .single();
      if (error || !data) {
        toast.error(
          error?.code === "PGRST205" || error?.code === "42P01"
            ? SETUP_HINT
            : "Não foi possível registrar a tentativa.",
        );
        return;
      }
      setRows((list) => [...list, data as AttemptRow]);
      toast.success(`Tentativa registrada (${CHANNEL_LABEL[channel]}).`);
    },
    [supabase, accountId, user?.id],
  );

  const undoLast = useCallback(
    async (deal: Deal) => {
      const id = summaries.get(deal.id)?.lastId;
      if (!id) return;
      const { error } = await supabase.from("deal_contact_attempts").delete().eq("id", id);
      if (error) {
        toast.error("Não foi possível desfazer.");
        return;
      }
      setRows((list) => list.filter((r) => r.id !== id));
      toast.success("Última tentativa desfeita.");
    },
    [supabase, summaries],
  );

  return { available, summaries, lastInbound, add, undoLast };
}

/** The line under a card: how many tries so far, and a way to add one. */
export function AttemptBar({ deal, attempts }: { deal: Deal; attempts: ContactAttempts }) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const summary = attempts.summaries.get(deal.id);
  if (!attempts.available || deal.status === "won" || deal.status === "lost") return null;

  async function record(channel: AttemptChannel) {
    setBusy(true);
    await attempts.add(deal, channel);
    setBusy(false);
    setChoosing(false);
  }

  return (
    <div className="-mt-1 rounded-b-xl border border-t-0 border-border/50 bg-card px-3 py-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">
          {attemptLine(summary)}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {summary?.lastId && !choosing && (
            <button
              type="button"
              title="Desfazer a última tentativa"
              aria-label="Desfazer a última tentativa"
              onClick={() => void attempts.undoLast(deal)}
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
          )}
          {!choosing && (
            <button
              type="button"
              onClick={() => setChoosing(true)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/10"
            >
              <Plus className="h-3 w-3" />
              Tentativa
            </button>
          )}
        </span>
      </div>
      {choosing && (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {(Object.keys(CHANNEL_LABEL) as AttemptChannel[]).map((channel) => (
            <button
              key={channel}
              type="button"
              disabled={busy}
              onClick={() => void record(channel)}
              className="rounded-md border border-border px-2 py-1 text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
            >
              {CHANNEL_LABEL[channel]}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={() => setChoosing(false)}
            className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
          >
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The same deals, laid out by how many times the clinic has tried to
 * reach each one. Read-only on purpose: a card changes column when an
 * attempt is recorded or the contact writes back, never by dragging.
 */
export function AttemptsBoard({
  stages,
  deals,
  attempts,
  onEditDeal,
}: {
  stages: PipelineStage[];
  deals: Deal[];
  attempts: ContactAttempts;
  onEditDeal: (deal: Deal) => void;
}) {
  const stageById = useMemo(() => new Map(stages.map((s) => [s.id, s])), [stages]);
  const columns = useMemo(() => {
    const map = new Map<AttemptBucket, Deal[]>(ATTEMPT_COLUMNS.map((c) => [c.id, []]));
    for (const deal of deals) {
      if (deal.status === "won" || deal.status === "lost") continue;
      const inbound = deal.contact_id ? attempts.lastInbound.get(deal.contact_id) : null;
      map.get(attemptBucket(attempts.summaries.get(deal.id), inbound))!.push(deal);
    }
    return map;
  }, [deals, attempts.summaries, attempts.lastInbound]);

  if (!attempts.available) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
        {SETUP_HINT}
      </p>
    );
  }

  return (
    <div className="flex gap-3 overflow-x-auto pb-4">
      {ATTEMPT_COLUMNS.map((column) => {
        const list = columns.get(column.id) ?? [];
        return (
          <div
            key={column.id}
            className="flex w-[85vw] min-w-[260px] max-w-[320px] shrink-0 flex-col rounded-xl border border-border bg-card/60 p-4 lg:w-auto lg:max-w-none lg:flex-1 lg:basis-[260px] lg:shrink"
          >
            <div className="-mx-4 -mt-4 rounded-t-xl border-b border-border bg-muted px-4 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="truncate text-sm font-semibold text-foreground">{column.name}</h3>
                <span className="shrink-0 rounded-full bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground">
                  {list.length}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{column.hint}</p>
            </div>
            <div className="mt-3 flex flex-1 flex-col gap-2">
              {list.length === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-lg border-2 border-dashed border-border py-10 text-xs text-muted-foreground">
                  Ninguém aqui
                </div>
              ) : (
                list.map((deal) => (
                  <div key={deal.id}>
                    <DealCard
                      deal={deal}
                      stage={stageById.get(deal.stage_id) ?? null}
                      onEdit={onEditDeal}
                    />
                    <AttemptBar deal={deal} attempts={attempts} />
                  </div>
                ))
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
