"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Check,
  Clock,
  Pencil,
  Repeat,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addDays, utcToZoned, zonedToUtc } from "@/lib/agenda/slots";
import {
  DEFAULT_CHECKLISTS,
  LIVE_KINDS,
  isLiveKind,
  isOverdue,
  liveLine,
  moveItem,
  shortTime,
  type LiveKind,
} from "@/lib/clinic/checklist";
import { cn } from "@/lib/utils";
import { Panel, type PanelTone } from "./panel";
import { useConfirm } from "./confirm";
import { CLINIC_TZ, SETUP_HINT, clinicToday, isMissingSchema, selectClass } from "./shared";

const EXTRAS_HINT =
  "Para usar horário limite e os números ao vivo, execute o arquivo rotina-checklists.sql no SQL Editor do Supabase.";

interface Item {
  id: string;
  title: string;
  repeat_daily: boolean;
  due_time?: string | null;
  live?: string | null;
}

interface ChecklistCardProps {
  list: "medica" | "secretaria";
  title: string;
  tone?: PanelTone;
  canEdit: boolean;
}

const timeClass =
  "h-8 rounded-lg border border-border bg-muted px-2 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary";

export function ChecklistCard({ list, title, tone = "navy", canEdit }: ChecklistCardProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [day] = useState(clinicToday);
  const [items, setItems] = useState<Item[]>([]);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [counts, setCounts] = useState<Partial<Record<LiveKind, number>>>({});
  const [newTitle, setNewTitle] = useState("");
  const [newDue, setNewDue] = useState("");
  const [repeat, setRepeat] = useState(true);
  const [missing, setMissing] = useState(false);
  // False while the database lacks the columns of rotina-checklists.sql.
  const [extras, setExtras] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const [editing, setEditing] = useState<{
    id: string;
    title: string;
    due: string;
    live: string;
  } | null>(null);
  const [nowTime, setNowTime] = useState(() => utcToZoned(new Date(), CLINIC_TZ).time);

  const loadCounts = useCallback(
    async (kinds: LiveKind[]) => {
      if (!accountId || kinds.length === 0) return;
      const now = new Date();
      const tomorrow = addDays(day, 1);
      const range = (d: string) => [
        zonedToUtc(d, "00:00", CLINIC_TZ).toISOString(),
        zonedToUtc(addDays(d, 1), "00:00", CLINIC_TZ).toISOString(),
      ];
      const next: Partial<Record<LiveKind, number>> = {};
      await Promise.all(
        kinds.map(async (kind) => {
          let count: number | null = null;
          if (kind === "unconfirmed_tomorrow") {
            const [from, to] = range(tomorrow);
            ({ count } = await supabase
              .from("appointments")
              .select("id", { count: "exact", head: true })
              .eq("account_id", accountId)
              .eq("status", "scheduled")
              .gte("starts_at", from)
              .lt("starts_at", to));
          } else if (kind === "visits_not_closed") {
            const [from] = range(day);
            ({ count } = await supabase
              .from("appointments")
              .select("id", { count: "exact", head: true })
              .eq("account_id", accountId)
              .in("status", ["scheduled", "confirmed"])
              .gte("starts_at", from)
              .lt("ends_at", now.toISOString()));
          } else {
            ({ count } = await supabase
              .from("conversations")
              .select("id", { count: "exact", head: true })
              .eq("account_id", accountId)
              .gt("unread_count", 0));
          }
          if (typeof count === "number") next[kind] = count;
        }),
      );
      setCounts(next);
    },
    [accountId, day, supabase],
  );

  const load = useCallback(async () => {
    if (!accountId) return;
    const itemsQuery = (columns: string) =>
      supabase
        .from("clinic_checklist_items")
        .select(columns)
        .eq("account_id", accountId)
        .eq("list", list)
        .or(`repeat_daily.eq.true,day.eq.${day}`)
        .order("position")
        .order("created_at");
    const [first, d] = await Promise.all([
      itemsQuery("id, title, repeat_daily, day, due_time, live"),
      supabase
        .from("clinic_checklist_done")
        .select("item_id")
        .eq("account_id", accountId)
        .eq("day", day),
    ]);
    let i = first;
    let hasExtras = true;
    if (i.error && isMissingSchema(i.error.code)) {
      // The table may exist without the newer columns.
      i = await itemsQuery("id, title, repeat_daily, day");
      hasExtras = false;
    }
    const err = i.error ?? d.error;
    if (err) {
      setMissing(isMissingSchema(err.code));
      return;
    }
    setMissing(false);
    setExtras(hasExtras);
    const rows = (i.data ?? []) as unknown as Item[];
    setItems(rows);
    setDone(new Set((d.data ?? []).map((r) => r.item_id as string)));
    setNowTime(utcToZoned(new Date(), CLINIC_TZ).time);
    const kinds = Array.from(new Set(rows.map((r) => r.live).filter(isLiveKind)));
    void loadCounts(kinds);
  }, [accountId, day, list, supabase, loadCounts]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function toggle(id: string, checked: boolean) {
    if (!accountId) return;
    const { error } = checked
      ? await supabase
          .from("clinic_checklist_done")
          .upsert(
            { account_id: accountId, item_id: id, day },
            { onConflict: "item_id,day", ignoreDuplicates: true },
          )
      : await supabase.from("clinic_checklist_done").delete().eq("item_id", id).eq("day", day);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const t = newTitle.trim();
    if (!t || !accountId) return;
    const { error } = await supabase.from("clinic_checklist_items").insert({
      account_id: accountId,
      list,
      title: t,
      repeat_daily: repeat,
      day: repeat ? null : day,
      position: items.length,
      ...(extras && newDue ? { due_time: newDue } : {}),
    });
    if (error) {
      toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    setNewTitle("");
    setNewDue("");
    await load();
  }

  async function remove(id: string, itemTitle: string) {
    const ok = await confirm({
      title: "Excluir esta tarefa do checklist?",
      description: itemTitle,
    });
    if (!ok) return;
    const { error } = await supabase.from("clinic_checklist_items").delete().eq("id", id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await load();
  }

  async function move(id: string, step: -1 | 1) {
    const order = moveItem(
      items.map((i) => i.id),
      id,
      step,
    );
    setBusy(true);
    // Renumber the whole list: positions from older rows can repeat.
    const results = await Promise.all(
      order.map((itemId, position) =>
        supabase.from("clinic_checklist_items").update({ position }).eq("id", itemId),
      ),
    );
    setBusy(false);
    const failed = results.find((r) => r.error);
    if (failed?.error) toast.error(`Não foi possível mudar a ordem: ${failed.error.message}`);
    await load();
  }

  async function saveEdit() {
    if (!editing) return;
    const t = editing.title.trim();
    if (!t) return;
    const { error } = await supabase
      .from("clinic_checklist_items")
      .update({
        title: t,
        ...(extras ? { due_time: editing.due || null, live: editing.live || null } : {}),
      })
      .eq("id", editing.id);
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setEditing(null);
    await load();
  }

  async function useSuggested() {
    if (!accountId) return;
    setBusy(true);
    const { error } = await supabase.from("clinic_checklist_items").insert(
      DEFAULT_CHECKLISTS[list].map((item, position) => ({
        account_id: accountId,
        list,
        title: item.title,
        repeat_daily: true,
        day: null,
        position,
        ...(extras && item.live ? { live: item.live } : {}),
      })),
    );
    setBusy(false);
    if (error) {
      toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    await load();
  }

  const doneCount = items.filter((i) => done.has(i.id)).length;

  return (
    <Panel title={title} tone={tone}>
      {confirmDialog}
      {missing ? (
        <p className="text-sm text-muted-foreground">{SETUP_HINT}</p>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              <span className="text-lg font-semibold tabular-nums text-foreground">
                {doneCount} de {items.length}
              </span>{" "}
              concluídas hoje
            </p>
            {items.length > 0 && doneCount === items.length && (
              <p className="text-sm font-medium text-emerald-600">Tudo feito</p>
            )}
          </div>
          <div
            className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={items.length}
            aria-valuenow={doneCount}
          >
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width]"
              style={{ width: items.length ? `${(doneCount / items.length) * 100}%` : "0%" }}
            />
          </div>

          <ul className="mt-4 grid gap-2">
            {items.length === 0 && (
              <li className="grid gap-2 rounded-xl border border-dashed border-border px-3 py-4">
                <span className="text-sm text-muted-foreground">Nenhuma tarefa cadastrada.</span>
                {canEdit && (
                  <span>
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={useSuggested}>
                      Usar a lista sugerida ({DEFAULT_CHECKLISTS[list].length} tarefas)
                    </Button>
                  </span>
                )}
              </li>
            )}
            {items.map((item, index) => {
              const checked = done.has(item.id);
              const due = shortTime(item.due_time);
              const late = isOverdue(item.due_time, nowTime, checked);
              const live = isLiveKind(item.live) ? item.live : null;
              const liveInfo = live ? LIVE_KINDS.find((k) => k.kind === live) : undefined;
              const liveCount = live ? counts[live] : undefined;

              if (editing?.id === item.id) {
                return (
                  <li key={item.id} className="grid gap-2 rounded-xl border border-primary/50 bg-card p-3">
                    <Input
                      value={editing.title}
                      aria-label="Texto da tarefa"
                      autoFocus
                      onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void saveEdit();
                        if (e.key === "Escape") setEditing(null);
                      }}
                    />
                    {extras && (
                      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                        <label className="flex items-center gap-2">
                          Fazer até
                          <input
                            type="time"
                            value={editing.due}
                            onChange={(e) => setEditing({ ...editing, due: e.target.value })}
                            className={timeClass}
                          />
                        </label>
                        <label className="flex min-w-0 items-center gap-2">
                          Mostrar
                          <select
                            value={editing.live}
                            onChange={(e) => setEditing({ ...editing, live: e.target.value })}
                            className={`${selectClass} min-w-0 max-w-full`}
                          >
                            <option value="">nenhum número</option>
                            {LIVE_KINDS.map((k) => (
                              <option key={k.kind} value={k.kind}>
                                {k.option}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Button type="button" size="sm" disabled={!editing.title.trim()} onClick={saveEdit}>
                        <Check className="mr-1 h-4 w-4" /> Salvar
                      </Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        <X className="mr-1 h-4 w-4" /> Cancelar
                      </Button>
                    </div>
                  </li>
                );
              }

              return (
                <li
                  key={item.id}
                  className={cn(
                    "group flex items-start gap-3 rounded-xl border px-3 py-3 transition-colors",
                    checked
                      ? "border-border bg-muted/50"
                      : late
                        ? "border-red-500/40 bg-red-500/5"
                        : "border-border bg-card hover:border-foreground/25",
                  )}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={item.title}
                    disabled={!canEdit}
                    onClick={() => toggle(item.id, !checked)}
                    className={cn(
                      "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                      "disabled:cursor-not-allowed disabled:opacity-50",
                      checked
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-foreground/40 bg-card hover:border-emerald-600",
                    )}
                  >
                    {checked && <Check className="size-4" strokeWidth={3} />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        "text-[15px] font-medium leading-snug",
                        checked ? "text-muted-foreground line-through" : "text-foreground",
                      )}
                    >
                      {item.title}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        {item.repeat_daily ? (
                          <Repeat className="size-3.5" />
                        ) : (
                          <CalendarDays className="size-3.5" />
                        )}
                        {item.repeat_daily ? "Todos os dias" : "Só hoje"}
                      </span>
                      {due && (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1",
                            late && "font-semibold text-red-600",
                          )}
                        >
                          <Clock className="size-3.5" />
                          {late ? `Atrasada, era até ${due}` : `Fazer até ${due}`}
                        </span>
                      )}
                    </p>
                    {live && liveInfo && typeof liveCount === "number" && (
                      <p
                        className={cn(
                          "mt-2 inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2.5 py-1.5 text-xs",
                          liveCount > 0
                            ? "bg-amber-500/15 font-medium text-foreground"
                            : "bg-emerald-500/10 text-muted-foreground",
                        )}
                      >
                        {liveLine(live, liveCount)}
                        {liveCount > 0 && (
                          <Link
                            href={liveInfo.href}
                            className="font-semibold text-primary underline-offset-2 hover:underline"
                          >
                            {liveInfo.linkLabel}
                          </Link>
                        )}
                      </p>
                    )}
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center text-muted-foreground">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="Subir"
                        title="Subir"
                        disabled={busy || index === 0}
                        onClick={() => move(item.id, -1)}
                      >
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="Descer"
                        title="Descer"
                        disabled={busy || index === items.length - 1}
                        onClick={() => move(item.id, 1)}
                      >
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="Editar"
                        title="Editar"
                        onClick={() =>
                          setEditing({
                            id: item.id,
                            title: item.title,
                            due,
                            live: live ?? "",
                          })
                        }
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 hover:text-red-600"
                        aria-label="Excluir tarefa"
                        title="Excluir"
                        onClick={() => remove(item.id, item.title)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {canEdit && (
            <form onSubmit={add} className="mt-3 grid gap-2 border-t border-border pt-3">
              <div className="flex gap-2">
                <Input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Nova tarefa do checklist"
                  aria-label="Nova tarefa do checklist"
                />
                <Button type="submit" variant="outline" disabled={!newTitle.trim()}>
                  Adicionar
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={repeat}
                    onChange={(e) => setRepeat(e.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                  Repetir todos os dias
                </label>
                {extras && (
                  <label className="flex items-center gap-2">
                    Fazer até
                    <input
                      type="time"
                      value={newDue}
                      onChange={(e) => setNewDue(e.target.value)}
                      className={timeClass}
                    />
                  </label>
                )}
              </div>
              {!extras && <p className="text-xs text-muted-foreground">{EXTRAS_HINT}</p>}
            </form>
          )}
        </>
      )}
    </Panel>
  );
}
