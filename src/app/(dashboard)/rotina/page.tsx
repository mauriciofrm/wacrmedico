"use client";

import { useCan } from "@/hooks/use-can";
import { ChecklistCard } from "@/components/clinic/checklist-card";
import { TasksBoard } from "@/components/clinic/tasks-board";
import { TodayPanel } from "@/components/clinic/today-panel";
import { BirthdaysCard, TomorrowPsychologistsCard } from "@/components/clinic/people-cards";

export default function RotinaPage() {
  const canEdit = useCan("send-messages");
  return (
    <div className="grid gap-6">
      <TodayPanel showRoutine={false} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <BirthdaysCard />
        <TomorrowPsychologistsCard />
      </div>
      <section className="grid gap-3">
        <h2 className="text-base font-semibold text-foreground">Tarefas</h2>
        <TasksBoard canEdit={canEdit} />
      </section>
      <section className="grid gap-3">
        <h2 className="text-base font-semibold text-foreground">Checklists de hoje</h2>
        <div className="grid gap-4 lg:grid-cols-2">
          <ChecklistCard list="medica" title="Checklist da médica" tone="green" canEdit={canEdit} />
          <ChecklistCard list="secretaria" title="Checklist da secretária" tone="violet" canEdit={canEdit} />
        </div>
      </section>
    </div>
  );
}
