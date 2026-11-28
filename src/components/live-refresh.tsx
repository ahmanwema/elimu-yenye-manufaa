"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Keeps the live class page current while a session is LIVE: re-renders the server component
 * every few seconds, so a teacher sees a student arrive or raise a hand without reloading, and a
 * student sees a mic or whiteboard grant. Client state survives a refresh (the audio room stays
 * connected). Paused while the tab is hidden. A stop-gap until the page listens to changes
 * (media plan M2/M3); every render still re-authorizes on the server.
 */
export function LiveRefresh({ intervalMs = 5000 }: { intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null) timer = setInterval(() => router.refresh(), intervalMs);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        router.refresh();
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, intervalMs]);
  return null;
}
