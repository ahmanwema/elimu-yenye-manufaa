"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { IDLE } from "@/lib/action-result";
import { joinSessionAction } from "@/server/actions/live-class";

/**
 * Opening the live page is the decision to attend (owner, 2026-11-28): this joins the session
 * from this browser once, without a "Join" button. The server action re-authorizes exactly as the
 * button did; on success the page re-renders with the audio and classroom controls.
 */
export function LiveAutoJoin({ sessionId, joiningLabel, retryLabel, messages }: { sessionId: string; joiningLabel: string; retryLabel: string; messages: Record<string, string> }) {
  const router = useRouter();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setError(null);
    const fd = new FormData();
    fd.set("sessionId", sessionId);
    const result = await joinSessionAction(IDLE, fd);
    if (result.status === "error") setError(messages[result.code] ?? messages.error ?? "");
    else router.refresh();
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Joining once on arrival is the point of this component.
    void join();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return error ? (
    <div className="card" role="alert">
      <p>{error}</p>
      <button type="button" className="button button-primary" onClick={() => void join()}>
        {retryLabel}
      </button>
    </div>
  ) : (
    <p className="muted" aria-busy="true">
      {joiningLabel}
    </p>
  );
}
