"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Panel } from "@/components/clinic/panel";
import { useConfirm } from "@/components/clinic/confirm";
import { brDate, clinicToday, isMissingSchema } from "@/components/clinic/shared";
import { addDays } from "@/lib/agenda/slots";
import {
  BUCKET_LABEL,
  daysLate,
  matchesPending,
  pendingBucket,
  pendingWho,
  type PendingBucket,
  type PendingItem,
} from "@/lib/clinic/pendings";

const HINT = "Falta executar o arquivo pendencias.sql no SQL Editor do Supabase.";
const TABS: PendingBucket[] = ["late", "today", "soon", "closed"];
/** Closed items stay on the last tab for this long. */
const CLOSED_DAYS = 30;

interface ContactHit {
  id: string;
  name: string | null;
  phone: string | null;
}

/** Characters that would break a PostgREST `or` filter. */
function safeTerm(raw: string): string {
  return raw.replace(/[,()%*\\]/g, " ").trim();
}

export default function PendenciasPage() {
  const supabase = createClient();
  const router = useRouter();
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const today = clinicToday();
  const [confirm, confirmDialog] = useConfirm();

  const [items, setItems] = useState<PendingItem[]>([]);
  const [missing, setMissing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<PendingBucket>("late");
  const [search, setSearch] = useState("");

  // New item.
  const [who, setWho] = useState("");
  const [contactId, setContactId] = useState<string | null>(null);
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [what, setWhat] = useState("");
  const [due, setDue] = useState(today);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  // The row being closed or pushed to another day.
  const [acting, setActing] = useState<{ id: string; mode: "done" | "later" } | null>(null);
  const [outcome, setOutcome] = useState("");
  const [laterDay, setLaterDay] = useState("");

  const load = useCallback(async () => {
    if (!accountId) return;
    const since = new Date(Date.now() - CLOSED_DAYS * 86_400_000).toISOString();
    const cols =
      "id, contact_id, patient_name, description, notes, due_on, status, outcome, closed_at, contact:contacts(id, name)";
    const [open, closed] = await Promise.all([
      supabase
        .from("patient_pendings")
        .select(cols)
        .eq("account_id", accountId)
        .eq("status", "open")
        .order("due_on")
        .limit(2000),
      supabase
        .from("patient_pendings")
        .select(cols)
        .eq("account_id", accountId)
        .neq("status", "open")
        .gte("closed_at", since)
        .order("closed_at", { ascending: false })
        .limit(300),
    ]);
    const error = open.error ?? closed.error;
    if (error) {
      setMissing(isMissingSchema(error.code));
      if (!isMissingSchema(error.code)) toast.error(`Não foi possível carregar: ${error.message}`);
      setLoaded(true);
      return;
    }
    setMissing(false);
    setItems([...(open.data ?? []), ...(closed.data ?? [])] as unknown as PendingItem[]);
    setLoaded(true);
  }, [accountId, supabase]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Suggest patients from the CRM while the name is typed.
  useEffect(() => {
    if (!accountId || contactId) return;
    const term = safeTerm(who);
    const mine = ++seq.current;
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
      if (mine !== seq.current) return;
      setHits((data ?? []) as ContactHit[]);
    }, 250);
    return () => clearTimeout(timer);
  }, [accountId, contactId, who, supabase]);

  const counts = useMemo(() => {
    const c: Record<PendingBucket, number> = { late: 0, today: 0, soon: 0, closed: 0 };
    for (const i of items) c[pendingBucket(i, today)] += 1;
    return c;
  }, [items, today]);

  const visible = useMemo(
    () => items.filter((i) => pendingBucket(i, today) === tab && matchesPending(i, search)),
    [items, today, tab, search],
  );

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const description = what.trim();
    if (!description || !due || !accountId) return;
    setSaving(true);
    const { error } = await supabase.from("patient_pendings").insert({
      account_id: accountId,
      contact_id: contactId,
      patient_name: who.trim() || null,
      description,
      notes: notes.trim() || null,
      due_on: due,
    });
    setSaving(false);
    if (error) {
      toast.error(isMissingSchema(error.code) ? HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    setWho("");
    setContactId(null);
    setHits([]);
    setWhat("");
    setNotes("");
    setDue(today);
    toast.success("Pendência anotada.");
    await load();
  }

  async function patch(id: string, values: Record<string, unknown>, okMessage: string) {
    const { error } = await supabase.from("patient_pendings").update(values).eq("id", id);
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setActing(null);
    setOutcome("");
    setLaterDay("");
    toast.success(okMessage);
    await load();
  }

  async function openConversation(id: string) {
    const { data } = await supabase
      .from("conversations")
      .select("id")
      .eq("contact_id", id)
      .order("last_message_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data?.id) router.push(`/inbox?c=${data.id}`);
    else toast.info("Este paciente ainda não tem conversa no WhatsApp.");
  }

  async function cancel(item: PendingItem) {
    const ok = await confirm({
      title: "Esta pendência não precisa mais ser feita?",
      description: [pendingWho(item), item.description].filter(Boolean).join(" · "),
      confirmLabel: "Não precisa mais",
    });
    if (!ok) return;
    await patch(
      item.id,
      { status: "cancelled", closed_at: new Date().toISOString() },
      "Pendência retirada da lista.",
    );
  }

  if (missing) {
    return (
      <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
        {HINT}
      </p>
    );
  }

  return (
    <div className="grid gap-6">
      {confirmDialog}

      {canEdit && (
        <Panel title="Anotar uma pendência" tone="navy">
          <form onSubmit={add} className="grid gap-3 p-4 md:grid-cols-2">
            <div className="relative grid gap-1">
              <Label htmlFor="pend-who">Paciente (opcional)</Label>
              <Input
                id="pend-who"
                value={who}
                autoComplete="off"
                onChange={(e) => {
                  setWho(e.target.value);
                  setContactId(null);
                }}
                placeholder="Digite o nome ou o telefone"
              />
              {contactId && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400">
                  Ligada ao cadastro do paciente.
                </p>
              )}
              {!contactId && hits.length > 0 && (
                <ul className="absolute left-0 right-0 top-full z-10 mt-1 overflow-hidden rounded-lg border border-border bg-popover shadow-md">
                  {hits.map((h) => (
                    <li key={h.id}>
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted"
                        onClick={() => {
                          setWho(h.name?.trim() || h.phone || "");
                          setContactId(h.id);
                          setHits([]);
                        }}
                      >
                        <span className="truncate">{h.name?.trim() || "Sem nome"}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{h.phone}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="grid gap-1">
              <Label htmlFor="pend-due">Para quando</Label>
              <Input
                id="pend-due"
                type="date"
                value={due}
                onChange={(e) => setDue(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-1 md:col-span-2">
              <Label htmlFor="pend-what">O que precisa ser feito</Label>
              <Input
                id="pend-what"
                value={what}
                onChange={(e) => setWhat(e.target.value)}
                placeholder="Ex.: ligar para remarcar a consulta"
                required
              />
            </div>
            <div className="grid gap-1 md:col-span-2">
              <Label htmlFor="pend-notes">Observação (opcional)</Label>
              <Input id="pend-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            <div className="md:col-span-2">
              <Button type="submit" disabled={saving || !what.trim()}>
                Anotar pendência
              </Button>
            </div>
          </form>
        </Panel>
      )}

      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Situação da pendência">
            {TABS.map((t) => {
              const active = tab === t;
              return (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t)}
                  className={
                    active
                      ? "rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
                      : "rounded-lg px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
                  }
                >
                  {BUCKET_LABEL[t]}
                  {t !== "closed" && ` (${counts[t]})`}
                </button>
              );
            })}
          </div>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por paciente ou assunto"
            className="h-9 w-full sm:w-72"
            aria-label="Buscar pendências"
          />
        </div>

        {tab === "closed" && (
          <p className="text-xs text-muted-foreground">
            Feitas ou retiradas nos últimos {CLOSED_DAYS} dias.
          </p>
        )}

        {loaded && visible.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            {search.trim()
              ? "Nenhuma pendência com esse texto nesta aba."
              : tab === "late"
                ? "Nenhuma pendência atrasada."
                : tab === "today"
                  ? "Nada para hoje."
                  : tab === "soon"
                    ? "Nenhuma pendência para os próximos dias."
                    : "Nenhuma pendência concluída neste período."}
          </p>
        ) : (
          <ul className="grid gap-2">
            {visible.map((item) => {
              const name = pendingWho(item);
              const late = item.status === "open" ? daysLate(item.due_on, today) : 0;
              const isActing = acting?.id === item.id;
              return (
                <li
                  key={item.id}
                  className={`rounded-xl border bg-card px-4 py-3 ${
                    late > 0 ? "border-red-300 dark:border-red-900" : "border-border"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium text-foreground">
                        {item.description}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {name ? `${name} · ` : ""}
                        {item.status === "open" ? (
                          <>
                            para {brDate(item.due_on)}
                            {late > 0 && (
                              <span className="font-semibold text-red-600 dark:text-red-400">
                                {" "}
                                · atrasada há {late} {late === 1 ? "dia" : "dias"}
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            {item.status === "done" ? "feita" : "retirada"}
                            {item.closed_at ? ` em ${brDate(item.closed_at.slice(0, 10))}` : ""}
                          </>
                        )}
                      </p>
                      {item.notes && (
                        <p className="mt-1 whitespace-pre-line break-words text-xs text-muted-foreground">
                          {item.notes}
                        </p>
                      )}
                      {item.outcome && (
                        <p className="mt-1 break-words text-xs text-foreground">
                          O que aconteceu: {item.outcome}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {item.contact_id && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void openConversation(item.contact_id as string)}
                        >
                          Abrir conversa
                        </Button>
                      )}
                      {canEdit && item.status === "open" && !isActing && (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setLaterDay(addDays(today, 1));
                              setActing({ id: item.id, mode: "later" });
                            }}
                          >
                            Lembrar outro dia
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => void cancel(item)}>
                            Não precisa mais
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => {
                              setOutcome("");
                              setActing({ id: item.id, mode: "done" });
                            }}
                          >
                            Feito
                          </Button>
                        </>
                      )}
                      {canEdit && item.status !== "open" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            void patch(
                              item.id,
                              { status: "open", closed_at: null },
                              "Pendência reaberta.",
                            )
                          }
                        >
                          Reabrir
                        </Button>
                      )}
                    </div>
                  </div>

                  {isActing && acting.mode === "done" && (
                    <form
                      className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void patch(
                          item.id,
                          {
                            status: "done",
                            outcome: outcome.trim() || null,
                            closed_at: new Date().toISOString(),
                          },
                          "Pendência concluída.",
                        );
                      }}
                    >
                      <Input
                        autoFocus
                        value={outcome}
                        onChange={(e) => setOutcome(e.target.value)}
                        placeholder="O que aconteceu? (opcional)"
                        className="h-8 min-w-0 flex-1"
                      />
                      <Button type="submit" size="sm">
                        Concluir
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setActing(null)}>
                        Voltar
                      </Button>
                    </form>
                  )}
                  {isActing && acting.mode === "later" && (
                    <form
                      className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!laterDay) return;
                        void patch(
                          item.id,
                          { due_on: laterDay },
                          `Vai aparecer de novo em ${brDate(laterDay)}.`,
                        );
                      }}
                    >
                      <Label htmlFor={`later-${item.id}`} className="text-xs">
                        Lembrar em
                      </Label>
                      <Input
                        id={`later-${item.id}`}
                        type="date"
                        min={today}
                        value={laterDay}
                        onChange={(e) => setLaterDay(e.target.value)}
                        className="h-8 w-40"
                        required
                      />
                      <Button type="submit" size="sm">
                        Salvar
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setActing(null)}>
                        Voltar
                      </Button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
