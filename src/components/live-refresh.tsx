"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

/**
 * Keeps the live class page current while a session is LIVE: re-renders the server component
 * every few seconds, so a teacher sees a student arrive or ask to speak without reloading, and a
 * student sees a mic grant. Client state survives a refresh (the audio room stays connected).
 * Paused while the tab is hidden. A stop-gap until the page listens to changes (media plan M3).
 *
 * A refresh is only started when the previous one has finished: a render can take longer than
 * the interval (distant database), and a refresh started on top of a pending one supersedes it,
 * so the page would never update at all (seen 2026-11-28).
 */
export function LiveRefresh({ intervalMs = 5000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const pendingRef = useRef(false);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    const tick = () => {
      // Not while a window (e.g. "start a lesson") is open over the page, nor in a hidden tab.
      if (document.hidden || pendingRef.current || document.querySelector("dialog[open]")) return;
      pendingRef.current = true;
      startTransition(() => router.refresh());
    };
    const timer = setInterval(tick, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, intervalMs]);
  return null;
}
