"use client";

import { useActionState, useState } from "react";
import type { Dictionary } from "@/i18n/dictionaries";
import type { ActionResult } from "@/lib/action-result";
import { createReciterAction } from "@/server/actions/quran";

/** Adds a reciter (stage Q1, A169 A): own uploads, or a Quran Foundation reciter. */
export function QuranReciterForm({
  strings,
  results,
  qfReciters,
}: {
  strings: Dictionary["quranAdmin"]["reciters"];
  results: Dictionary["results"];
  qfReciters: { id: number; name: string; style: string | null }[] | null;
}) {
  const [source, setSource] = useState<"UPLOAD" | "QURAN_FOUNDATION">(qfReciters?.length ? "QURAN_FOUNDATION" : "UPLOAD");
  const [qfId, setQfId] = useState<string>(qfReciters?.[0] ? String(qfReciters[0].id) : "");
  const [name, setName] = useState(qfReciters?.[0] ? label(qfReciters[0]) : "");
  const [state, action, pending] = useActionState(createReciterAction, { status: "idle" } as ActionResult);
  // A reciter just added leaves the list: choose the first one still offered, and its name, so the
  // form never keeps the id and name of a reciter that is no longer in the list.
  const offered = qfReciters?.map((r) => r.id).join(",") ?? "";
  const [seen, setSeen] = useState(offered);
  if (seen !== offered) {
    setSeen(offered);
    if (!qfReciters?.some((r) => String(r.id) === qfId)) {
      const first = qfReciters?.[0];
      setQfId(first ? String(first.id) : "");
      setName(first ? label(first) : "");
    }
  }
  return (
    <form action={action} className="form">
      <fieldset>
        <legend>{strings.source}</legend>
        <label className="row">
          <input type="radio" name="source" value="QURAN_FOUNDATION" checked={source === "QURAN_FOUNDATION"} onChange={() => setSource("QURAN_FOUNDATION")} disabled={!qfReciters?.length} />
          {strings.sourceQf}
        </label>
        <label className="row">
          <input type="radio" name="source" value="UPLOAD" checked={source === "UPLOAD"} onChange={() => setSource("UPLOAD")} />
          {strings.sourceUpload}
        </label>
      </fieldset>
      {source === "QURAN_FOUNDATION" ? (
        qfReciters ? (
          <label>
            {strings.qfReciter}
            <select
              name="qfRecitationId"
              value={qfId}
              onChange={(e) => {
                setQfId(e.target.value);
                const r = qfReciters.find((x) => String(x.id) === e.target.value);
                if (r) setName(label(r));
              }}
            >
              {qfReciters.map((r) => (
                <option key={r.id} value={r.id}>
                  {label(r)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="message message-error">{strings.qfUnavailable}</p>
        )
      ) : null}
      <label>
        {strings.name}
        <input name="name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        {strings.permissionNote}
        <textarea name="permissionNote" required maxLength={1000} rows={2} defaultValue={source === "QURAN_FOUNDATION" ? "Quran Foundation Content API (Developer Terms 2026-11-20); reciter credited on the Qur'an pages." : ""} key={source} />
      </label>
      <button type="submit" className="button button-primary" disabled={pending} aria-busy={pending}>
        {pending ? strings.submitting : strings.submit}
      </button>
      <p role="status" aria-live="polite" className={state.status === "error" ? "message message-error" : "message"}>
        {state.status === "ok" ? results.done : state.status === "error" ? results[state.code] : null}
      </p>
    </form>
  );
}

const label = (r: { name: string; style: string | null }) => (r.style ? `${r.name} (${r.style})` : r.name);
