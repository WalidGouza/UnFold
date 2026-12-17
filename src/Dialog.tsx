import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type AppError, toAppError } from "./api";

/** A modal built on <dialog>, which traps focus and gives it back to the invoking control. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // A layout effect closes the dialog while it is still in the page, so focus can return.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("input, textarea")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon" aria-label="Close" onClick={onClose}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  );
}

type FormDialogProps = {
  title: string;
  dirty: boolean;
  submitLabel: string;
  errorAction?: ReactNode;
  /** Must only save: if it throws, the draft stays open and the user can retry. */
  onSave: () => Promise<void>;
  onSaved: () => void;
  onClose: () => void;
  children: ReactNode;
};

/** A form that never drops a draft silently: closing it or the window offers Save, Discard or Stay. */
export function FormDialog(props: FormDialogProps) {
  const form = useRef<HTMLFormElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState<"dialog" | "app" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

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
    form.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.onSave();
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
    <Dialog title={props.title} onClose={close}>
      <form ref={form} onSubmit={submit} onInvalidCapture={() => setLeaving(null)}>
        <div className="dialog-body">{props.children}</div>
        {error && (
          <div ref={alert} className="notice" role="alert" tabIndex={-1}>
            <p>{error.message}</p>
            {props.errorAction}
          </div>
        )}
        {/* The keys stop React from turning the clicked "Stay" button into the submit button. */}
        {leaving ? (
          <footer key="leaving" role="group" aria-label="Unsaved changes">
            <p>You have unsaved changes.</p>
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
            <button className="primary" disabled={busy}>
              Save
            </button>
          </footer>
        ) : (
          <footer key="editing">
            <button type="button" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              {error?.kind === "storage" ? "Retry" : props.submitLabel}
            </button>
          </footer>
        )}
      </form>
    </Dialog>
  );
}
