import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type AppError, toAppError } from "./api";

type Props = {
  title: string;
  dirty: boolean;
  submitLabel: string;
  /** What is still missing keeps the submit button off. */
  complete?: boolean;
  danger?: boolean;
  /** For a dialog that has nothing to cancel. */
  submitOnly?: boolean;
  errorAction?: ReactNode;
  /** What saving is called when asked before leaving. */
  leaveLabel?: string;
  /** Must only save: if it throws, the draft stays open and the user can retry. `false` keeps it open without an error. */
  onSave: () => Promise<void | false>;
  onSaved: () => void;
  onClose: () => void;
  children: ReactNode;
};

/**
 * A modal form that never drops a draft silently: closing it or the window offers Save, Discard or Stay.
 * <dialog> traps focus and gives it back to the invoking control.
 */
export function FormDialog({ complete = true, ...props }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [leaving, setLeaving] = useState<"dialog" | "app" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  const focusField = () => dialog.current!.querySelector<HTMLElement>("input, textarea")?.focus();

  // A layout effect closes the dialog while it is still in the page, so focus can return.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    focusField();
    return () => element.close();
  }, []);

  const dirty = useRef(props.dirty);
  useEffect(() => {
    dirty.current = props.dirty;
  });

  useEffect(() => {
    const listening = getCurrentWindow().onCloseRequested((event) => {
      if (!dirty.current) return;
      event.preventDefault();
      setLeaving("app");
    });
    return () => void listening.then((stop) => stop());
  }, []);

  // The busy button was disabled and lost focus, so the message takes it.
  useEffect(() => {
    if (error) alert.current!.focus();
  }, [error]);

  function close() {
    if (busy) return;
    if (props.dirty) setLeaving("dialog");
    else props.onClose();
  }

  function stay() {
    setLeaving(null);
    focusField();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if ((await props.onSave()) === false) {
        setLeaving(null);
        setBusy(false);
        return;
      }
    } catch (error) {
      setError(toAppError(error));
      setLeaving(null);
      setBusy(false);
      return;
    }
    if (leaving === "app") await getCurrentWindow().destroy();
    else props.onSaved();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        // The view around the dialog also leaves on Escape.
        e.stopPropagation();
        close();
      }}
    >
      <form onSubmit={submit} onInvalidCapture={() => setLeaving(null)}>
        <div className="line">
          <h2 id={titleId}>{props.title}</h2>
          <button type="button" title="Close" aria-label="Close" disabled={busy} onClick={close}>
            <X />
          </button>
        </div>
        {props.children}
        {error && props.errorAction}
        {error && (
          <div ref={alert} role="alert" tabIndex={-1}>
            {error.message}
          </div>
        )}
        {/* The keys stop React from turning the clicked "Stay" button into the submit button. */}
        {leaving ? (
          <div key="leaving" className="line leaving" role="group" aria-label="Unsaved changes">
            <span>You have unsaved changes.</span>
            <button type="button" autoFocus onClick={stay}>
              Stay
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => (leaving === "app" ? getCurrentWindow().destroy() : props.onClose())}
            >
              Discard
            </button>
            <button className="primary" disabled={busy || !complete}>
              {props.leaveLabel ?? "Save"}
            </button>
          </div>
        ) : (
          <div key="editing" className="line">
            {props.submitOnly ? (
              <span />
            ) : (
              <button type="button" disabled={busy} onClick={close}>
                Cancel
              </button>
            )}
            <button className={props.danger ? "danger" : "primary"} disabled={busy || !complete}>
              {error?.kind === "storage" ? "Retry" : props.submitLabel}
            </button>
          </div>
        )}
      </form>
    </dialog>
  );
}
