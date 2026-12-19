"use client";

import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseCount, type PlanType, type Psychologist } from "@/lib/clinic/plans";
import { whatsappLink } from "@/lib/clinic/birthdays";
import { Panel } from "../panel";
import { useConfirm } from "../confirm";

interface SettingsProps {
  canEdit: boolean;
  reload: () => Promise<void>;
}

/** The kinds of plan the clinic sells, with what each one includes. */
export function PlanTypesPanel({ types, canEdit, reload }: SettingsProps & { types: PlanType[] }) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [name, setName] = useState("");
  const [visits, setVisits] = useState("3");
  const [confirm, confirmDialog] = useConfirm();
  const [sessions, setSessions] = useState("0");

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || !accountId) return;
    const { error } = await supabase.from("plan_types").insert({
      account_id: accountId,
      name: n,
      doctor_visits: parseCount(visits),
      psych_sessions: parseCount(sessions),
    });
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setName("");
    await reload();
  }

  async function update(id: string, patch: Partial<PlanType>) {
    const { error } = await supabase.from("plan_types").update(patch).eq("id", id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await reload();
  }

  async function remove(type: PlanType) {
    const ok = await confirm({
      title: `Excluir o tipo "${type.name}"?`,
      description: "Os planos já criados continuam como estão.",
    });
    if (!ok) return;
    const { error } = await supabase.from("plan_types").delete().eq("id", type.id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await reload();
  }

  return (
    <Panel title="Tipos de plano" tone="navy">
      {confirmDialog}
      <p className="text-sm text-muted-foreground">
        Cada tipo diz quantas consultas médicas e quantas sessões com psicólogo o plano inclui.
        Mudar um tipo não altera os planos que já existem.
      </p>
      <ul className="mt-3 divide-y divide-border">
        {types.length === 0 && (
          <li className="py-3 text-sm text-muted-foreground">Nenhum tipo cadastrado.</li>
        )}
        {types.map((type) => (
          <li key={type.id} className="flex flex-wrap items-center gap-3 py-2">
            <Input
              aria-label="Nome do tipo"
              defaultValue={type.name}
              key={`n-${type.id}-${type.name}`}
              disabled={!canEdit}
              className="h-8 min-w-0 flex-1 basis-48"
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== type.name) void update(type.id, { name: v });
              }}
            />
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Input
                type="number"
                min={0}
                max={60}
                aria-label="Consultas médicas"
                defaultValue={type.doctor_visits}
                key={`v-${type.id}-${type.doctor_visits}`}
                disabled={!canEdit}
                className="h-8 w-16"
                onBlur={(e) => {
                  const v = parseCount(e.target.value);
                  if (v !== type.doctor_visits) void update(type.id, { doctor_visits: v });
                }}
              />
              consultas médicas
            </label>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Input
                type="number"
                min={0}
                max={60}
                aria-label="Sessões com psicólogo"
                defaultValue={type.psych_sessions}
                key={`s-${type.id}-${type.psych_sessions}`}
                disabled={!canEdit}
                className="h-8 w-16"
                onBlur={(e) => {
                  const v = parseCount(e.target.value);
                  if (v !== type.psych_sessions) void update(type.id, { psych_sessions: v });
                }}
              />
              sessões com psicólogo
            </label>
            {canEdit && (
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Excluir tipo" onClick={() => remove(type)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          onSubmit={add}
          className="mt-3 grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-[minmax(0,1fr)_9rem_9rem_auto]"
        >
          <div className="grid gap-2">
            <Label htmlFor="pt-name">Novo tipo</Label>
            <Input id="pt-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Plano trimestral psiquiátrico" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="pt-visits">Consultas médicas</Label>
            <Input id="pt-visits" type="number" min={0} max={60} value={visits} onChange={(e) => setVisits(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="pt-sessions">Sessões psicólogo</Label>
            <Input id="pt-sessions" type="number" min={0} max={60} value={sessions} onChange={(e) => setSessions(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" disabled={!name.trim()}>
            Adicionar
          </Button>
        </form>
      )}
    </Panel>
  );
}

/** The psychologists who work with the clinic's plans. */
export function PsychologistsPanel({
  psychologists,
  canEdit,
  reload,
}: SettingsProps & { psychologists: Psychologist[] }) {
  const supabase = createClient();
  const { accountId } = useAuth();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  // Patients of each psychologist, from the contact records.
  const [patients, setPatients] = useState<Record<string, string[]>>({});
  const [confirm, confirmDialog] = useConfirm();

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("contacts")
        .select("name, psychologist_id")
        .eq("account_id", accountId)
        .not("psychologist_id", "is", null)
        .order("name")
        .limit(2000);
      if (cancelled || error) return;
      const next: Record<string, string[]> = {};
      for (const c of data ?? []) {
        const id = c.psychologist_id as string;
        (next[id] ??= []).push((c.name as string | null) || "Sem nome");
      }
      setPatients(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n || !accountId) return;
    const { error } = await supabase
      .from("psychologists")
      .insert({ account_id: accountId, name: n, phone: phone.trim() || null });
    if (error) {
      toast.error(`Não foi possível salvar: ${error.message}`);
      return;
    }
    setName("");
    setPhone("");
    await reload();
  }

  async function update(id: string, patch: Partial<Psychologist>) {
    const { error } = await supabase.from("psychologists").update(patch).eq("id", id);
    if (error) toast.error(`Não foi possível salvar: ${error.message}`);
    await reload();
  }

  async function remove(p: Psychologist) {
    const ok = await confirm({
      title: `Excluir ${p.name} da lista?`,
      description: "Os planos e os pacientes ligados a este psicólogo ficam sem psicólogo definido.",
    });
    if (!ok) return;
    const { error } = await supabase.from("psychologists").delete().eq("id", p.id);
    if (error) toast.error(`Não foi possível excluir: ${error.message}`);
    await reload();
  }

  return (
    <Panel title="Psicólogos" tone="navy">
      {confirmDialog}
      <ul className="divide-y divide-border">
        {psychologists.length === 0 && (
          <li className="py-3 text-sm text-muted-foreground">Nenhum psicólogo cadastrado.</li>
        )}
        {psychologists.map((p) => (
          <li key={p.id} className="grid gap-1 py-2">
            <div className="flex flex-wrap items-center gap-3">
            <Input
              aria-label="Nome"
              defaultValue={p.name}
              key={`n-${p.id}-${p.name}`}
              disabled={!canEdit}
              className="h-8 min-w-0 flex-1 basis-48"
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v && v !== p.name) void update(p.id, { name: v });
              }}
            />
            <Input
              aria-label="Telefone"
              defaultValue={p.phone ?? ""}
              key={`p-${p.id}-${p.phone ?? ""}`}
              disabled={!canEdit}
              placeholder="Telefone"
              className="h-8 w-44"
              onBlur={(e) => {
                const v = e.target.value.trim() || null;
                if (v !== p.phone) void update(p.id, { phone: v });
              }}
            />
            {whatsappLink(p.phone) && (
              <a
                href={whatsappLink(p.phone) ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm font-medium text-primary underline-offset-2 hover:underline"
              >
                Abrir WhatsApp
              </a>
            )}
            {canEdit && (
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Excluir psicólogo" onClick={() => remove(p)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
            </div>
            <p className="text-xs text-muted-foreground">
              {patients[p.id]?.length
                ? `Pacientes: ${patients[p.id].join(", ")}`
                : "Nenhum paciente ligado a este psicólogo no cadastro."}
            </p>
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          onSubmit={add}
          className="mt-3 grid items-end gap-3 border-t border-border pt-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto]"
        >
          <div className="grid gap-2">
            <Label htmlFor="psy-name">Novo psicólogo</Label>
            <Input id="psy-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome completo" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="psy-phone">Telefone (opcional)</Label>
            <Input id="psy-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" disabled={!name.trim()}>
            Adicionar
          </Button>
        </form>
      )}
    </Panel>
  );
}
