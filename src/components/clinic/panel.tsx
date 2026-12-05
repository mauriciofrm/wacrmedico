import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type PanelTone = "navy" | "blue" | "yellow" | "red" | "green" | "violet";

const TONES: Record<PanelTone, string> = {
  navy: "bg-[#051729]",
  blue: "bg-sky-500",
  yellow: "bg-amber-500",
  red: "bg-red-500",
  green: "bg-emerald-600",
  violet: "bg-violet-600",
};

interface PanelProps {
  title: string;
  tone?: PanelTone;
  /** Right side of the coloured title bar (a link, a count). */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** Card with a coloured title bar — the clinic screens' shared frame. */
export function Panel({ title, tone = "navy", action, className, children }: PanelProps) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-card shadow-sm",
        className,
      )}
    >
      <header
        className={cn(
          "flex items-center justify-between gap-3 px-4 py-2.5 text-white",
          TONES[tone],
        )}
      >
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

export const panelLinkClass =
  "text-xs font-medium text-white underline underline-offset-2 hover:no-underline";
