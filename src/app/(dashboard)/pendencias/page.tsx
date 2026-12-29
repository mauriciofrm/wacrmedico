"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, CalendarClock, Check, Hourglass, MessageCircle, Plus, RotateCcw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/clinic/confirm";
import { brDate, clinicToday, isMissingSchema } from "@/components/clinic/shared";
import { addDays } from "@/lib/agenda/slots";
import {
  BUCKET_LABEL,
  cleanNote,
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

const PILL =
  "rounded-full border-2 border-foreground/80 px-4 py-1.5 text-xs font-bold uppercase tracking-wide transition-colors";
const ACTION =
  "inline-flex items-center gap-1.5 rounded-lg border-2 border-foreground/80 bg-card px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-foreground transition-colors hover:bg-muted disabled:opacity-50";
const TAG = "rounded-md px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-white";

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
  // True when the day is being moved because the patient did not answer.
  const [noAnswer, setNoAnswer] = useState(false);
  const [showForm, setShowForm] = useState(false);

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
    setShowForm(false);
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
    setNoAnswer(false);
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
    <div className="grid gap-5">
      {confirmDialog}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-base font-semibold text-foreground">
          <span className="text-red-600 dark:text-red-400">
            {counts.late} {counts.late === 1 ? "atrasada" : "atrasadas"}
          </span>
          <span className="text-muted-foreground"> · </span>
          {counts.today} para hoje
          <span className="text-muted-foreground">
            {" "}
            · {counts.soon} {counts.soon === 1 ? "próxima" : "próximas"}
          </span>
        </p>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg border-2 border-foreground bg-foreground px-4 py-2 text-xs font-bold uppercase tracking-wide text-background transition-opacity hover:opacity-90"
          >
            {showForm ? <X className="size-4" /> : <Plus className="size-4" />}
            {showForm ? "Fechar" : "Nova pendência"}
          </button>
        )}
      </div>

      {canEdit && showForm && (
        <form
          onSubmit={add}
          className="grid gap-3 rounded-2xl border-2 border-foreground/80 bg-card p-4 md:grid-cols-2"
        >
          <div className="relative grid gap-1">
            <Label htmlFor="pend-who">Paciente (opcional)</Label>
            <Input
              id="pend-who"
              value={who}
              autoComplete="off"
              autoFocus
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
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar pelo nome do paciente ou pelo assunto"
          aria-label="Buscar pendências"
          className="h-12 w-full rounded-2xl border-2 border-foreground/80 bg-card pl-11 pr-4 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-primary"
        />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Situação da pendência">
        {TABS.map((t) => {
          const active = tab === t;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t)}
              className={`${PILL} ${
                active
                  ? "bg-foreground text-background"
                  : "bg-card text-foreground hover:bg-muted"
              }`}
            >
              {BUCKET_LABEL[t]}
              {t !== "closed" && ` (${counts[t]})`}
            </button>
          );
        })}
      </div>

      {tab === "closed" && (
        <p className="text-xs text-muted-foreground">
          Feitas ou retiradas nos últimos {CLOSED_DAYS} dias.
        </p>
      )}

      {loaded && visible.length === 0 ? (
        <p className="rounded-2xl border-2 border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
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
        <ul className="grid gap-4">
          {visible.map((item) => {
            const name = pendingWho(item);
            const open = item.status === "open";
            const late = open ? daysLate(item.due_on, today) : 0;
            const isActing = acting?.id === item.id;
            const note = cleanNote(item.notes);
            return (
              <li
                key={item.id}
                className={`rounded-2xl border-2 p-4 sm:p-5 ${
                  late > 0
                    ? "border-red-500 bg-red-50 dark:border-red-700 dark:bg-red-950/30"
                    : "border-foreground/80 bg-card"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1">
                    {item.contact_id ? (
                      <button
                        type="button"
                        onClick={() => void openConversation(item.contact_id as string)}
                        title="Abrir a conversa no WhatsApp"
                        className="max-w-full break-words text-left text-lg font-extrabold leading-tight text-foreground underline decoration-2 underline-offset-4 hover:text-primary"
                      >
                        {name || "Paciente sem nome"}
                      </button>
                    ) : (
                      <p className="break-words text-lg font-extrabold leading-tight text-foreground">
                        {name || "Sem paciente"}
                      </p>
                    )}
                    <p className="mt-1.5 break-words text-[15px] text-foreground">
                      {item.description}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Previsto: {brDate(item.due_on)}
                      {!open && item.closed_at
                        ? ` · ${item.status === "done" ? "Feita" : "Retirada"} em ${brDate(item.closed_at.slice(0, 10))}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <span
                      className={`${TAG} ${
                        open ? "bg-teal-600" : item.status === "done" ? "bg-emerald-600" : "bg-neutral-500"
                      }`}
                    >
                      {open ? "Pendente" : item.status === "done" ? "Realizada" : "Cancelada"}
                    </span>
                    {late > 0 && (
                      <span className={`${TAG} bg-red-600`}>
                        Atrasada há {late} {late === 1 ? "dia" : "dias"}
                      </span>
                    )}
                    {open && late === 0 && item.due_on === today && (
                      <span className={`${TAG} bg-amber-600`}>Para hoje</span>
                    )}
                  </div>
                </div>

                {note && (
                  <p className="mt-3 whitespace-pre-line break-words rounded-lg bg-foreground/5 px-3 py-2 text-sm text-foreground">
                    {note}
                  </p>
                )}
                {item.outcome && (
                  <p className="mt-2 break-words text-sm text-foreground">
                    <span className="font-semibold">O que aconteceu:</span> {item.outcome}
                  </p>
                )}

                {!isActing && (
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {canEdit && open && (
                      <>
                        <button
                          type="button"
                          className={`${ACTION} border-emerald-700 bg-emerald-600 text-white hover:bg-emerald-700`}
                          onClick={() => {
                            setOutcome("");
                            setActing({ id: item.id, mode: "done" });
                          }}
                        >
                          <Check className="size-3.5" /> Realizado
                        </button>
                        <button
                          type="button"
                          className={ACTION}
                          onClick={() => {
                            setNoAnswer(true);
                            setLaterDay(addDays(today, 1));
                            setActing({ id: item.id, mode: "later" });
                          }}
                        >
                          <Hourglass className="size-3.5" /> Paciente não respondeu
                        </button>
                        <button
                          type="button"
                          className={ACTION}
                          onClick={() => {
                            setNoAnswer(false);
                            setLaterDay(addDays(today, 1));
                            setActing({ id: item.id, mode: "later" });
                          }}
                        >
                          <CalendarClock className="size-3.5" /> Reagendar
                        </button>
                        <button type="button" className={ACTION} onClick={() => void cancel(item)}>
                          <Ban className="size-3.5" /> Cancelar
                        </button>
                      </>
                    )}
                    {item.contact_id && (
                      <button
                        type="button"
                        className={ACTION}
                        onClick={() => void openConversation(item.contact_id as string)}
                      >
                        <MessageCircle className="size-3.5" /> Abrir conversa
                      </button>
                    )}
                    {canEdit && !open && (
                      <button
                        type="button"
                        className={ACTION}
                        onClick={() =>
                          void patch(item.id, { status: "open", closed_at: null }, "Pendência reaberta.")
                        }
                      >
                        <RotateCcw className="size-3.5" /> Reabrir
                      </button>
                    )}
                  </div>
                )}

                {isActing && acting.mode === "done" && (
                  <form
                    className="mt-4 flex flex-wrap items-center gap-2"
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
                      className="h-9 min-w-0 flex-1 bg-card"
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
                    className="mt-4 flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!laterDay) return;
                      const values: Record<string, unknown> = { due_on: laterDay };
                      if (noAnswer) {
                        const line = `Paciente não respondeu em ${brDate(today)}.`;
                        values.notes = item.notes ? `${item.notes}\n${line}` : line;
                      }
                      void patch(item.id, values, `Vai aparecer de novo em ${brDate(laterDay)}.`);
                    }}
                  >
                    <Label htmlFor={`later-${item.id}`} className="text-sm">
                      {noAnswer ? "Não respondeu. Tentar de novo em" : "Lembrar em"}
                    </Label>
                    <Input
                      id={`later-${item.id}`}
                      type="date"
                      min={today}
                      value={laterDay}
                      onChange={(e) => setLaterDay(e.target.value)}
                      className="h-9 w-44 bg-card"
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
    </div>
  );
}
