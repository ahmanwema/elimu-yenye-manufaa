"use client";

import { useSyncExternalStore } from "react";
import type { Locale } from "@/i18n/config";

const key = "eym-layout";
function subscribe(update: () => void) {
  window.addEventListener("layoutchange", update);
  return () => window.removeEventListener("layoutchange", update);
}
function current() { return document.documentElement.dataset.ui === "01" ? "01" : "02"; }

export function LayoutPicker({locale}: {locale: Locale}) {
  const active = useSyncExternalStore(subscribe, current, () => "02");
  const names = {
    sw: ["Mwonekano", "Asili", "Gridi"],
    en: ["Layout", "Classic", "Grid"],
    ar: ["المظهر", "الأصلي", "الشبكة"],
  }[locale];
  function choose(id: string) {
    document.documentElement.setAttribute("data-ui", id);
    try { localStorage.setItem(key, id); } catch { /* Keep this tab's selection. */ }
    window.dispatchEvent(new Event("layoutchange"));
  }
  return (
    <div className="layout-picker" role="group" aria-label={names[0]}>
      {["01","02"].map((id,i) => (
        <button type="button" key={id} aria-pressed={active === id} onClick={() => choose(id)}>
          {i ? <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1 1h6v6H1zM9 1h6v6H9zM1 9h6v6H1zM9 9h6v6H9z"/></svg> :
            <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M1 3h14M1 8h14M1 13h14"/></svg>}
          UI {id} · {names[i+1]}
        </button>
      ))}
    </div>
  );
}
