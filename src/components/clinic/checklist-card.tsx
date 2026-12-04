"use client";

import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SETUP_HINT, clinicToday, isMissingSchema } from "./shared";

interface Item {
  id: string;
  title: string;
  repeat_daily: boolean;
}

interface ChecklistCardProps {
  list: "medica" | "secretaria";
  title: string;
  canEdit: boolean;
}

export function ChecklistCard({ list, title, canEdit }: ChecklistCardProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [day] = useState(clinicToday);
  const [items, setItems] = useState<Item[]>([]);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [newTitle, setNewTitle] = useState("");
  const [repeat, setRepeat] = useState(true);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const [i, d] = await Promise.all([
      supabase
        .from("clinic_checklist_items")
        .select("id, title, repeat_daily, day")
        .eq("account_id", accountId)
        .eq("list", list)
        .or(`repeat_daily.eq.true,day.eq.${day}`)
        .order("position")
        .order("created_at"),
      supabase
        .from("clinic_checklist_done")
        .select("item_id")
        .eq("account_id", accountId)
        .eq("day", day),
    ]);
    const err = i.error ?? d.error;
    if (err) {
      setMissing(isMissingSchema(err.code));
      return;
    }
    setMissing(false);
    setItems((i.data ?? []) as Item[]);
    setDone(new Set((d.data ?? []).map((r) => r.item_id as string)));
  }, [accountId, day, list, supabase]);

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
    });
    if (error) {
      toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    setNewTitle("");
    await load();
  }

  async function remove(id: string) {
    const { error } = await supabase.from("clinic_checklist_items").delete().eq("id", id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await load();
  }

  const doneCount = items.filter((i) => done.has(i.id)).length;

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {missing ? (
        <p className="mt-2 text-sm text-muted-foreground">{SETUP_HINT}</p>
      ) : (
        <>
          <p className="mt-0.5 text-sm text-muted-foreground">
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
              className="h-full bg-primary"
              style={{ width: items.length ? `${(doneCount / items.length) * 100}%` : "0%" }}
            />
          </div>

          <ul className="mt-3 divide-y divide-border">
            {items.length === 0 && (
              <li className="py-3 text-sm text-muted-foreground">Nenhuma tarefa cadastrada.</li>
            )}
            {items.map((item) => {
              const checked = done.has(item.id);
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
                  <label htmlFor={`chk-${item.id}`} className="min-w-0 flex-1">
                    <span
                      className={
                        checked
                          ? "block text-sm text-muted-foreground line-through"
                          : "block text-sm text-foreground"
                      }
                    >
                      {item.title}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {item.repeat_daily ? "Todos os dias" : "Só hoje"}
                    </span>
                  </label>
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Excluir item"
                      onClick={() => remove(item.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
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
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={repeat}
                  onChange={(e) => setRepeat(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                Repetir todos os dias
              </label>
            </form>
          )}
        </>
      )}
    </section>
  );
}
