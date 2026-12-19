"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Check, Pencil, Trash2, X } from "lucide-react";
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
import { Panel, type PanelTone } from "./panel";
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

  async function remove(id: string) {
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
      {missing ? (
        <p className="text-sm text-muted-foreground">{SETUP_HINT}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {doneCount} de {items.length} concluídas hoje
          </p>
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={items.length}
            aria-valuenow={doneCount}
          >
            <div
              className="h-full bg-emerald-500"
              style={{ width: items.length ? `${(doneCount / items.length) * 100}%` : "0%" }}
            />
          </div>

          <ul className="mt-3 divide-y divide-border">
            {items.length === 0 && (
              <li className="grid gap-2 py-3">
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
                  <li key={item.id} className="grid gap-2 py-2">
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
                <li key={item.id} className="flex items-start gap-3 py-2">
                  <input
                    type="checkbox"
                    id={`chk-${item.id}`}
                    checked={checked}
                    disabled={!canEdit}
                    onChange={(e) => toggle(item.id, e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <div className="min-w-0 flex-1">
                    <label
                      htmlFor={`chk-${item.id}`}
                      className={
                        checked
                          ? "block text-sm text-muted-foreground line-through"
                          : "block text-sm text-foreground"
                      }
                    >
                      {item.title}
                    </label>
                    <span className="block text-xs text-muted-foreground">
                      {item.repeat_daily ? "Todos os dias" : "Só hoje"}
                      {due && (
                        <span className={late ? "font-semibold text-red-500" : undefined}>
                          {late ? ` · atrasada, era até ${due}` : ` · até ${due}`}
                        </span>
                      )}
                    </span>
                    {live && liveInfo && typeof liveCount === "number" && (
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        <span className={liveCount > 0 ? "font-medium text-foreground" : undefined}>
                          {liveLine(live, liveCount)}
                        </span>{" "}
                        {liveCount > 0 && (
                          <Link href={liveInfo.href} className="text-primary hover:underline">
                            {liveInfo.linkLabel}
                          </Link>
                        )}
                      </span>
                    )}
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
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
                        className="h-7 w-7"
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
                        className="h-7 w-7"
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
                        className="h-7 w-7"
                        aria-label="Excluir item"
                        title="Excluir"
                        onClick={() => remove(item.id)}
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
