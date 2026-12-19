"use client";

import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, type PanelTone } from "./panel";
import { SETUP_HINT, isMissingSchema, selectClass } from "./shared";
import { useConfirm } from "./confirm";
import { fetchAccountMembers, memberLabel } from "@/lib/account/members";

type TaskStatus = "todo" | "doing" | "done";

interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  assignee: string | null;
  done_at: string | null;
}

const COLUMNS: { status: TaskStatus; title: string; tone: PanelTone }[] = [
  { status: "todo", title: "Tarefas a fazer", tone: "blue" },
  { status: "doing", title: "Em andamento", tone: "yellow" },
  { status: "done", title: "Concluídas", tone: "red" },
];

/** Finished tasks stay visible for a week, then drop off the board. */
const DONE_VISIBLE_MS = 7 * 86_400_000;

export function TasksBoard({ canEdit }: { canEdit: boolean }) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState("");
  const [missing, setMissing] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  // Names of the people on the account, for the "Quem?" picker.
  const [people, setPeople] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void fetchAccountMembers().then((members) => {
      if (cancelled) return;
      setPeople(Array.from(new Set(members.map(memberLabel).filter(Boolean))));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    if (!accountId) return;
    const { data, error } = await supabase
      .from("clinic_tasks")
      .select("id, title, status, assignee, done_at")
      .eq("account_id", accountId)
      .order("created_at");
    if (error) {
      setMissing(isMissingSchema(error.code));
      return;
    }
    setMissing(false);
    const cutoff = Date.now() - DONE_VISIBLE_MS;
    setTasks(
      ((data ?? []) as Task[]).filter(
        (t) => t.status !== "done" || !t.done_at || new Date(t.done_at).getTime() > cutoff,
      ),
    );
  }, [accountId, supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t || !accountId) return;
    const { error } = await supabase
      .from("clinic_tasks")
      .insert({ account_id: accountId, title: t });
    if (error) {
      toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    setTitle("");
    await load();
  }

  async function update(id: string, patch: Partial<Task>) {
    const full =
      patch.status !== undefined
        ? { ...patch, done_at: patch.status === "done" ? new Date().toISOString() : null }
        : patch;
    const { error } = await supabase.from("clinic_tasks").update(full).eq("id", id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await load();
  }

  async function remove(id: string, taskTitle: string) {
    if (!(await confirm({ title: "Excluir esta tarefa?", description: taskTitle }))) return;
    const { error } = await supabase.from("clinic_tasks").delete().eq("id", id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await load();
  }

  if (missing) {
    return <p className="text-sm text-muted-foreground">{SETUP_HINT}</p>;
  }

  return (
    <div className="grid gap-4">
      {confirmDialog}
      {canEdit && (
        <form onSubmit={add} className="flex gap-2">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Nova tarefa"
            aria-label="Nova tarefa"
          />
          <Button type="submit" disabled={!title.trim()}>
            Adicionar
          </Button>
        </form>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        {COLUMNS.map((col) => {
          const list = tasks.filter((t) => t.status === col.status);
          return (
            <Panel key={col.status} title={`${col.title} (${list.length})`} tone={col.tone}>
              <ul className="grid gap-2">
                {list.length === 0 && (
                  <li className="text-sm text-muted-foreground">Nenhuma tarefa.</li>
                )}
                {list.map((t) => (
                  <li key={t.id} className="rounded-lg border border-border p-3">
                    <p
                      className={
                        t.status === "done"
                          ? "text-sm text-muted-foreground line-through"
                          : "text-sm text-foreground"
                      }
                    >
                      {t.title}
                    </p>
                    {canEdit && (
                      <div className="mt-2 flex items-center gap-2">
                        <select
                          aria-label="Situação"
                          value={t.status}
                          onChange={(e) => update(t.id, { status: e.target.value as TaskStatus })}
                          className={selectClass}
                        >
                          <option value="todo">A fazer</option>
                          <option value="doing">Em andamento</option>
                          <option value="done">Concluída</option>
                        </select>
                        {people.length > 0 ? (
                          <select
                            aria-label="Responsável"
                            value={t.assignee ?? ""}
                            onChange={(e) => update(t.id, { assignee: e.target.value || null })}
                            className={`${selectClass} min-w-0 flex-1`}
                          >
                            <option value="">Quem?</option>
                            {/* A name typed before the picker existed stays selectable. */}
                            {t.assignee && !people.includes(t.assignee) && (
                              <option value={t.assignee}>{t.assignee}</option>
                            )}
                            {people.map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>
                        ) : (
                        <Input
                          aria-label="Responsável"
                          defaultValue={t.assignee ?? ""}
                          key={`${t.id}-${t.assignee ?? ""}`}
                          placeholder="Quem?"
                          className="h-8"
                          onBlur={(e) => {
                            const v = e.target.value.trim() || null;
                            if (v !== t.assignee) void update(t.id, { assignee: v });
                          }}
                        />
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Excluir tarefa"
                          onClick={() => remove(t.id, t.title)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                    {!canEdit && t.assignee && (
                      <p className="mt-1 text-xs text-muted-foreground">{t.assignee}</p>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          );
        })}
      </div>
    </div>
  );
}
