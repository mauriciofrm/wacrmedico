"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PlanKind, PlanType } from "@/lib/clinic/plans";
import { Panel } from "../panel";
import { SETUP_HINT, isMissingSchema, selectClass } from "../shared";

interface ContactHit {
  id: string;
  name: string | null;
  phone: string | null;
}

interface NewPlanFormProps {
  types: PlanType[];
  /** False while the database lacks planos-acompanhamento.sql. */
  extras: boolean;
  today: string;
  reload: () => Promise<void>;
}

/** Characters that would break a PostgREST `or` filter. */
function safeTerm(raw: string): string {
  return raw.replace(/[,()%*\\]/g, " ").trim();
}

export function NewPlanForm({ types, extras, today, reload }: NewPlanFormProps) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [name, setName] = useState("");
  const [contactId, setContactId] = useState<string | null>(null);
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [kind, setKind] = useState<PlanKind>("acompanhamento");
  const [typeId, setTypeId] = useState("");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState("");
  const [started, setStarted] = useState(true);
  const seq = useRef(0);

  // Suggest patients from the CRM while the name is typed.
  useEffect(() => {
    if (!accountId || contactId) return;
    const term = safeTerm(name);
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
  }, [accountId, contactId, name, supabase]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || !accountId) return;
    const type = types.find((t) => t.id === typeId);
    const { error } = await supabase.from("patient_plans").insert({
      account_id: accountId,
      contact_id: contactId,
      patient_name: n,
      kind,
      starts_on: start || null,
      ends_on: end || null,
      ...(extras
        ? {
            status: started ? "active" : "new",
            plan_type_id: type?.id ?? null,
            doctor_visits: type?.doctor_visits ?? 0,
            psych_sessions: type?.psych_sessions ?? 0,
          }
        : {}),
    });
    if (error) {
      toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      return;
    }
    setName("");
    setContactId(null);
    setHits([]);
    setEnd("");
    toast.success("Plano cadastrado.");
    await reload();
  }

  return (
    <Panel title="Novo plano" tone="navy">
      <form onSubmit={submit} className="grid gap-3">
        <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.5fr)_10rem_10rem]">
          <div className="relative grid gap-2">
            <Label htmlFor="pl-name">Paciente</Label>
            <Input
              id="pl-name"
              value={name}
              autoComplete="off"
              onChange={(e) => {
                setName(e.target.value);
                if (contactId) setContactId(null);
              }}
              placeholder="Nome ou telefone"
            />
            {hits.length > 0 && !contactId && (
              <ul className="absolute left-0 right-0 top-full z-10 mt-1 overflow-hidden rounded-lg border border-border bg-card shadow-md">
                {hits.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      className="block w-full px-3 py-2 text-left text-sm text-foreground hover:bg-muted"
                      onClick={() => {
                        setContactId(c.id);
                        setName(c.name || c.phone || "");
                        setHits([]);
                      }}
                    >
                      {c.name || "Sem nome"}
                      {c.phone ? <span className="text-muted-foreground"> · {c.phone}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="pl-kind">Linha</Label>
            <select
              id="pl-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as PlanKind)}
              className={`${selectClass} h-9`}
            >
              <option value="acompanhamento">Acompanhamento</option>
              <option value="emagrecimento">Emagrecimento</option>
            </select>
          </div>
          {extras && (
            <div className="grid gap-2">
              <Label htmlFor="pl-type">Tipo de plano</Label>
              <select
                id="pl-type"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
                className={`${selectClass} h-9`}
              >
                <option value="">Sem tipo</option>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="pl-start">Início</Label>
            <Input id="pl-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="pl-end">Término previsto</Label>
            <Input id="pl-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {contactId
            ? "Vinculado ao paciente do cadastro: as consultas do plano marcadas como realizadas na Agenda entram sozinhas na contagem."
            : "Sem vínculo com o cadastro. Escolha o paciente na lista para a Agenda contar as consultas sozinha."}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {extras ? (
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={started}
                onChange={(e) => setStarted(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              O plano já começou (desmarcado, entra como plano novo)
            </label>
          ) : (
            <span />
          )}
          <Button type="submit" disabled={!name.trim()}>
            Cadastrar plano
          </Button>
        </div>
      </form>
    </Panel>
  );
}
