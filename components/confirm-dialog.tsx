"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

export function Modal({
  labelledBy,
  onDismiss,
  children,
}: {
  labelledBy: string;
  onDismiss?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal-overlay"
      aria-labelledby={labelledBy}
      aria-modal="true"
      onKeyDown={event => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          "button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex='0']",
        )).filter(item => item.getClientRects().length && item.tabIndex >= 0);
        const first = controls[0];
        const last = controls.at(-1);
        const current = document.activeElement;
        const atStart = current === first || !controls.some(control => control === current);
        if (!first || (event.shiftKey ? atStart : current === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
      onCancel={event => {
        event.preventDefault();
        onDismiss?.();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onDismiss?.();
      }}
    >
      {children}
    </dialog>
  );
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  onCancel,
  onConfirm,
  busy = false,
  danger = false,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
  danger?: boolean;
}) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onDismiss={busy ? undefined : onCancel}>
      <div className="panel modal-card confirm-card" aria-busy={busy}>
        <h2 id={titleId}>{title}</h2>
        <div className="confirm-body">{children}</div>
        <div className="modal-foot">
          <button type="button" className="action" data-initial-focus disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button type="button" className={`primary${danger ? " danger" : ""}`} disabled={busy} onClick={onConfirm}>
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
