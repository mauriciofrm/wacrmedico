'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Clock, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import {
  SCHEDULE_MAX_RULES,
  defaultSchedule,
  describeRule,
  type AutoReplySchedule,
  type ScheduleRule,
} from '@/lib/ai/schedule';

const DAYS = [
  { id: 1, label: 'Seg' },
  { id: 2, label: 'Ter' },
  { id: 3, label: 'Qua' },
  { id: 4, label: 'Qui' },
  { id: 5, label: 'Sex' },
  { id: 6, label: 'Sáb' },
  { id: 0, label: 'Dom' },
];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

interface ScheduleState {
  available: boolean;
  configured: boolean;
  schedule?: AutoReplySchedule;
}

/**
 * Optional days and hours in which the bot answers on its own. Off =
 * it answers at any time. Saved apart from the rest of the AI form so
 * changing the hours never touches the provider key.
 */
export function AiScheduleCard({ canEdit }: { canEdit: boolean }) {
  const [state, setState] = useState<ScheduleState | null>(null);
  const [schedule, setSchedule] = useState<AutoReplySchedule>(defaultSchedule());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/ai/schedule')
      .then((res) => (res.ok ? res.json() : { available: false, configured: false }))
      .then((data: ScheduleState) => {
        if (cancelled) return;
        setState(data);
        if (data.schedule) setSchedule(data.schedule);
      })
      .catch(() => {
        if (!cancelled) setState({ available: false, configured: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function patchRule(index: number, patch: Partial<ScheduleRule>) {
    setSchedule((s) => ({
      ...s,
      rules: s.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
    }));
  }

  function toggleDay(index: number, day: number) {
    const days = schedule.rules[index].days;
    patchRule(index, {
      days: days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort(),
    });
  }

  function addRule(rule: ScheduleRule) {
    setSchedule((s) => ({ ...s, rules: [...s.rules, rule] }));
  }

  async function save() {
    if (schedule.rules.some((rule) => rule.days.length === 0)) {
      toast.error('Há um horário sem nenhum dia marcado. Marque um dia ou remova o horário.');
      return;
    }
    setSaving(true);
    const res = await fetch('/api/ai/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    setSaving(false);
    if (!res || !res.ok) {
      toast.error(data?.error ?? 'Não foi possível salvar os horários.');
      return;
    }
    if (data?.schedule) setSchedule(data.schedule);
    toast.success(
      schedule.enabled
        ? 'Horários salvos. O agente só responde dentro deles.'
        : 'Programação desligada. O agente responde a qualquer hora.',
    );
  }

  if (!state) return null;
  const disabled = !canEdit || saving;
  const full = schedule.rules.length >= SCHEDULE_MAX_RULES;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Clock className="h-4 w-4 text-primary" /> Dias e horários do agente
        </CardTitle>
        <CardDescription>
          Opcional. Escolha quando o agente responde sozinho, por exemplo fora do
          expediente, no almoço e aos domingos. Fora desses horários ele fica em silêncio e a
          mensagem espera a equipe na caixa de entrada. Lembretes de consulta e pós-consulta
          da Agenda não dependem destes horários.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!state.available ? (
          <p className="text-sm text-muted-foreground">
            Falta executar o arquivo horarios-do-agente.sql no SQL Editor do Supabase.
          </p>
        ) : !state.configured ? (
          <p className="text-sm text-muted-foreground">
            Salve primeiro a configuração do agente (provedor e chave).
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  Responder só nos dias e horários abaixo
                </p>
                <p className="text-xs text-muted-foreground">
                  Desligado, o agente responde a qualquer hora. Vale apenas com a resposta
                  automática ligada.
                </p>
              </div>
              <Switch
                checked={schedule.enabled}
                disabled={disabled}
                onCheckedChange={(v) => setSchedule((s) => ({ ...s, enabled: Boolean(v) }))}
              />
            </div>

            {schedule.enabled && (
              <>
                {schedule.rules.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    Nenhum horário ainda. Sem horários, o agente não responde em nenhum
                    momento.
                  </p>
                )}

                {schedule.rules.map((rule, index) => {
                  const wholeDay = rule.start === rule.end;
                  return (
                    <div key={index} className="space-y-3 rounded-md border border-border p-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {DAYS.map((day) => {
                          const on = rule.days.includes(day.id);
                          return (
                            <button
                              key={day.id}
                              type="button"
                              disabled={disabled}
                              aria-pressed={on}
                              onClick={() => toggleDay(index, day.id)}
                              className={`rounded-md border px-2.5 py-1 text-xs ${
                                on
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border text-muted-foreground hover:text-foreground'
                              }`}
                            >
                              {day.label}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => patchRule(index, { days: ALL_DAYS })}
                          className="rounded-md px-2 py-1 text-xs text-primary hover:bg-primary/10"
                        >
                          Todos
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="flex items-center gap-2 text-sm text-foreground">
                          <input
                            type="checkbox"
                            className="size-4"
                            checked={wholeDay}
                            disabled={disabled}
                            onChange={(e) =>
                              patchRule(
                                index,
                                e.target.checked
                                  ? { start: '00:00', end: '00:00' }
                                  : { start: '19:00', end: '06:00' },
                              )
                            }
                          />
                          O dia inteiro
                        </label>
                        {!wholeDay && (
                          <span className="flex items-center gap-2 text-sm text-foreground">
                            das
                            <input
                              type="time"
                              aria-label="Início"
                              value={rule.start}
                              disabled={disabled}
                              onChange={(e) =>
                                e.target.value && patchRule(index, { start: e.target.value })
                              }
                              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                            />
                            às
                            <input
                              type="time"
                              aria-label="Fim"
                              value={rule.end}
                              disabled={disabled}
                              onChange={(e) =>
                                e.target.value && patchRule(index, { end: e.target.value })
                              }
                              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                            />
                          </span>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={disabled}
                          title="Remover este horário"
                          aria-label="Remover este horário"
                          className="ml-auto h-8 w-8 p-0 text-destructive hover:text-destructive"
                          onClick={() =>
                            setSchedule((s) => ({
                              ...s,
                              rules: s.rules.filter((_, i) => i !== index),
                            }))
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {rule.days.length === 0
                          ? 'Marque pelo menos um dia.'
                          : `O agente responde: ${describeRule(rule)}.`}
                      </p>
                    </div>
                  );
                })}

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled || full}
                    onClick={() => addRule({ days: ALL_DAYS, start: '19:00', end: '06:00' })}
                  >
                    <Plus className="mr-2 h-4 w-4" /> Adicionar horário
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled || full}
                    onClick={() => addRule({ days: [0], start: '00:00', end: '00:00' })}
                  >
                    <Plus className="mr-2 h-4 w-4" /> Adicionar dia inteiro
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Um horário que termina antes de começar, como das 19:00 às 06:00, atravessa
                  a noite e acaba na manhã seguinte. Horário de Brasília.
                </p>
              </>
            )}

            {canEdit && (
              <div className="flex justify-end">
                <Button type="button" onClick={save} disabled={saving}>
                  {saving ? 'Salvando…' : 'Salvar horários'}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
