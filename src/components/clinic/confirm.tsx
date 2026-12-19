"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

interface ConfirmOptions {
  title: string;
  description?: string;
  /** Text of the button that goes ahead. */
  confirmLabel?: string;
}

/**
 * A confirmation popup that reads like `window.confirm`:
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   if (!(await confirm({ title: "Excluir a tarefa?" }))) return;
 *
 * Render `confirmDialog` once anywhere in the component.
 */
export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback((next: ConfirmOptions) => {
    // A question still open is answered "no" by the new one.
    resolver.current?.(false);
    setOptions(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  function answer(ok: boolean) {
    resolver.current?.(ok);
    resolver.current = null;
    setOptions(null);
  }

  const dialog = (
    <Dialog open={options !== null} onOpenChange={(open) => !open && answer(false)}>
      <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">{options?.title}</DialogTitle>
          {options?.description && (
            <DialogDescription className="text-muted-foreground">
              {options.description}
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogFooter className="border-border bg-popover">
          <Button type="button" variant="outline" onClick={() => answer(false)}>
            Cancelar
          </Button>
          <Button type="button" variant="destructive" onClick={() => answer(true)}>
            {options?.confirmLabel ?? "Excluir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return [confirm, dialog];
}
