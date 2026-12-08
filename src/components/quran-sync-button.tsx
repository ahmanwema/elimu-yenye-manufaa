"use client";

import { useState } from "react";
import type { Dictionary } from "@/i18n/dictionaries";
import { syncQuranNowAction } from "@/server/actions/quran";

/** "Sync now" for the Super Admin (stage Q1). The first sync takes minutes; later ones seconds. */
export function QuranSyncButton({ strings }: { strings: Dictionary["quranAdmin"]["sync"] }) {
  const [state, setState] = useState<{ text: string; error: boolean } | null>(null);
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    setState({ text: strings.running, error: false });
    const res = await syncQuranNowAction().catch(() => null);
    setRunning(false);
    if (!res || res.status !== "ok" || !res.data) return setState({ text: strings.failed, error: true });
    const d = res.data;
    if (d.busy) return setState({ text: strings.busy, error: true });
    const ok = d.resources.filter((r) => r.status !== "failed" && r.status !== "deferred").length;
    const failed = d.resources.filter((r) => r.status === "failed").length;
    const text = strings.result.replace("{ok}", String(ok)).replace("{failed}", String(failed)).replace("{fonts}", String(d.fonts.changed));
    setState({ text: d.done ? text : `${text} ${strings.partial}`, error: failed > 0 });
  };
  return (
    <div className="form">
      <button type="button" className="button button-primary" onClick={() => void run()} disabled={running} aria-busy={running}>
        {strings.button}
      </button>
      <p role="status" aria-live="polite" className={state?.error ? "message message-error" : "message"}>
        {state?.text}
      </p>
    </div>
  );
}
