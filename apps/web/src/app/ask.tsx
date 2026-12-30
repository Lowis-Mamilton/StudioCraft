// Questions in the app's own dialog instead of the browser's confirm / prompt:
// `await ask({...})` from anywhere, one <AskDialog /> in the page.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

interface Question {
  title: string;
  text?: string;
  /** Asks for a line of text, starting with this. */
  input?: string;
  yes: string;
  no: string;
}

let current: { q: Question; done: (answer: string | null) => void } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

/** The text (or "" without an input) when confirmed, null when cancelled. */
export function ask(q: Question): Promise<string | null> {
  current?.done(null);
  return new Promise((resolve) => {
    current = {
      q,
      done: (answer) => {
        current = null;
        emit();
        resolve(answer);
      },
    };
    emit();
  });
}

export const askDiscard = async () => (await ask({ title: "Discard your changes?", text: "This model has changes that are not saved to a file.", yes: "Discard changes", no: "Keep building" })) !== null;

export function AskDialog() {
  const open = useSyncExternalStore(
    (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    () => current,
  );
  return open ? <Dialog key={open.q.title} q={open.q} done={open.done} /> : null;
}

function Dialog({ q, done }: { q: Question; done: (answer: string | null) => void }) {
  const [text, setText] = useState(q.input ?? "");
  const back = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    const el = back.current;
    return () => el?.focus?.({ preventScroll: true });
  }, []);
  const asks = q.input !== undefined;
  return (
    <div className="modal-backdrop ask-backdrop" onClick={() => done(null)}>
      <form
        className="modal ask"
        role="alertdialog"
        aria-modal="true"
        aria-label={q.title}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") done(null);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!asks || text.trim()) done(text.trim());
        }}
      >
        <h2>{q.title}</h2>
        {q.text && <p>{q.text}</p>}
        {asks && <input className="field" value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} autoFocus aria-label={q.title} />}
        <div className="ask-buttons">
          <button type="button" className="btn" onClick={() => done(null)}>
            {q.no}
          </button>
          <button type="submit" className="btn primary" autoFocus={!asks}>
            {q.yes}
          </button>
        </div>
      </form>
    </div>
  );
}
