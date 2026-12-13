"use client";

import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";

type Panel = { id: string; label: string; content: ReactNode };

/**
 * The Qur'an index's tabs (owner request 2026-12-13): Surahs, Juz, Pages, one shown at a time.
 * The chosen tab is kept in the address (#juz, #pages) so Back from the reader returns to it.
 * The panels are rendered on the server; this only switches which one is visible.
 */
export function QuranIndexTabs({ label, panels }: { label: string; panels: Panel[] }) {
  const [active, setActive] = useState(panels[0]?.id ?? "");

  useEffect(() => {
    const fromHash = () => {
      const id = window.location.hash.slice(1);
      if (panels.some((p) => p.id === id)) setActive(id);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [panels]);

  const choose = (id: string) => {
    setActive(id);
    history.replaceState(null, "", id === panels[0]?.id ? window.location.pathname + window.location.search : `#${id}`);
  };

  // Arrow keys move between tabs (WAI-ARIA tabs pattern); in RTL, left and right swap.
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = e.key === "ArrowRight" ? (rtl ? -1 : 1) : e.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    if (!step) return;
    e.preventDefault();
    const next = panels[(i + step + panels.length) % panels.length];
    choose(next.id);
    document.getElementById(`quran-tab-${next.id}`)?.focus();
  };

  return (
    <>
      <div role="tablist" aria-label={label} className="tabs">
        {panels.map((p, i) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            id={`quran-tab-${p.id}`}
            aria-selected={active === p.id}
            aria-controls={`quran-panel-${p.id}`}
            tabIndex={active === p.id ? 0 : -1}
            onClick={() => choose(p.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {p.label}
          </button>
        ))}
      </div>
      {panels.map((p) => (
        <div key={p.id} role="tabpanel" id={`quran-panel-${p.id}`} aria-labelledby={`quran-tab-${p.id}`} hidden={active !== p.id}>
          {p.content}
        </div>
      ))}
    </>
  );
}
