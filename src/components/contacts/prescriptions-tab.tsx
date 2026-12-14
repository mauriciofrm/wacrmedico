"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, FileText, Loader2, Send, Trash2, Upload } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import {
  MEDIA_MAX_BYTES_BY_KIND,
  deleteAccountMedia,
  uploadAccountMedia,
} from "@/lib/storage/upload-media";
import { isMissingSchema } from "@/components/clinic/shared";

const BUCKET = "chat-media";
const ACCEPT = "application/pdf,image/jpeg,image/png";
const SETUP_HINT =
  "Falta executar o arquivo pos-consulta-receitas.sql no SQL Editor do Supabase.";

interface Prescription {
  id: string;
  file_name: string;
  file_url: string;
  file_path: string | null;
  sent_at: string | null;
  created_at: string;
}

function isImage(name: string): boolean {
  return /\.(jpe?g|png)$/i.test(name);
}

function dateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The file sits at a public address so WhatsApp can fetch it; a random
 *  prefix keeps that address impossible to guess. */
function unguessable(file: File): File {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const ext = /\.[^.]+$/.exec(file.name)?.[0] ?? "";
  return new File([file], `rx-${token}${ext}`, { type: file.type });
}

export function PrescriptionsTab({
  contactId,
  contactName,
  accountId,
}: {
  contactId: string;
  contactName: string;
  accountId: string | null;
}) {
  const supabase = createClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Prescription[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from("patient_prescriptions")
      .select("id, file_name, file_url, file_path, sent_at, created_at")
      .eq("contact_id", contactId)
      .order("created_at", { ascending: false });
    if (error) {
      setMissing(isMissingSchema(error.code));
      if (!isMissingSchema(error.code)) toast.error("Não foi possível carregar as receitas.");
    } else {
      setMissing(false);
      setItems((data ?? []) as Prescription[]);
    }
    setLoading(false);
  }, [supabase, contactId]);

  useEffect(() => {
    // Setters run after the awaited query, not synchronously here.
    void load();
  }, [load]);

  async function handleFile(file: File) {
    if (!accountId) {
      toast.error("Sessão expirada. Entre de novo no sistema.");
      return;
    }
    const image = file.type.startsWith("image/");
    if (!image && file.type !== "application/pdf") {
      toast.error("Envie a receita em PDF, JPG ou PNG.");
      return;
    }
    const max = image ? MEDIA_MAX_BYTES_BY_KIND.image : MEDIA_MAX_BYTES_BY_KIND.document;
    if (file.size > max) {
      toast.error(`Arquivo grande demais. O limite é ${Math.round(max / 1024 / 1024)} MB.`);
      return;
    }
    setUploading(true);
    try {
      const { publicUrl, path } = await uploadAccountMedia(BUCKET, unguessable(file));
      const { error } = await supabase.from("patient_prescriptions").insert({
        account_id: accountId,
        contact_id: contactId,
        file_name: file.name,
        file_url: publicUrl,
        file_path: path,
      });
      if (error) {
        void deleteAccountMedia(BUCKET, path).catch(() => {});
        toast.error(isMissingSchema(error.code) ? SETUP_HINT : `Não foi possível salvar: ${error.message}`);
      } else {
        toast.success("Receita anexada.");
        await load();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível anexar o arquivo.");
    } finally {
      setUploading(false);
    }
  }

  async function send(item: Prescription) {
    setSendingId(item.id);
    try {
      const first = contactName.trim().split(/\s+/)[0] || "";
      const res = await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_id: contactId,
          message_type: isImage(item.file_name) ? "image" : "document",
          media_url: item.file_url,
          filename: item.file_name,
          content_text: first ? `Olá, ${first}! Segue a sua receita.` : "Segue a sua receita.",
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(`O WhatsApp não aceitou o envio: ${payload?.error || `HTTP ${res.status}`}`);
        return;
      }
      const sentAt = new Date().toISOString();
      await supabase.from("patient_prescriptions").update({ sent_at: sentAt }).eq("id", item.id);
      setItems((list) => list.map((p) => (p.id === item.id ? { ...p, sent_at: sentAt } : p)));
      toast.success("Receita enviada pelo WhatsApp.");
    } catch {
      toast.error("Falha de conexão ao enviar a receita.");
    } finally {
      setSendingId(null);
    }
  }

  async function remove(item: Prescription) {
    const { error } = await supabase.from("patient_prescriptions").delete().eq("id", item.id);
    if (error) {
      toast.error("Não foi possível excluir a receita.");
      return;
    }
    if (item.file_path) void deleteAccountMedia(BUCKET, item.file_path).catch(() => {});
    setConfirmDeleteId(null);
    setItems((list) => list.filter((p) => p.id !== item.id));
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="size-5 animate-spin text-primary" />
      </div>
    );
  }
  if (missing) {
    return <p className="text-xs text-muted-foreground">{SETUP_HINT}</p>;
  }

  return (
    <div className="grid gap-3">
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void handleFile(file);
        }}
      />
      <Button
        type="button"
        size="sm"
        className="justify-self-start"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
      >
        {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
        Anexar receita (PDF ou foto)
      </Button>

      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhuma receita anexada para este paciente.</p>
      ) : (
        <ul className="grid gap-2">
          {items.map((item) => (
            <li key={item.id} className="rounded-lg border border-border bg-muted/40 p-3">
              <div className="flex items-start gap-2">
                <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{item.file_name}</p>
                  <p className="text-xs text-muted-foreground">
                    Anexada em {dateTime(item.created_at)}
                    {item.sent_at ? ` · enviada em ${dateTime(item.sent_at)}` : " · ainda não enviada"}
                  </p>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={sendingId !== null}
                  onClick={() => send(item)}
                >
                  {sendingId === item.id ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Send className="size-4" />
                  )}
                  {item.sent_at ? "Enviar de novo" : "Enviar pelo WhatsApp"}
                </Button>
                <a
                  href={item.file_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="size-3.5" />
                  Abrir
                </a>
                {confirmDeleteId === item.id ? (
                  <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                    Excluir esta receita?
                    <Button type="button" size="sm" variant="destructive" onClick={() => remove(item)}>
                      Excluir
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancelar
                    </Button>
                  </span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="ml-auto text-muted-foreground"
                    aria-label="Excluir receita"
                    onClick={() => setConfirmDeleteId(item.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">
        O WhatsApp só aceita o envio de arquivo até 24 horas depois da última mensagem do
        paciente. Fora desse prazo, envie primeiro um modelo aprovado e mande a receita quando
        ele responder.
      </p>
    </div>
  );
}
