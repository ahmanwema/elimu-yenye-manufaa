"use client";

import { useEffect, useState } from "react";
import { inPiece, type LayoutWord, type WordRef } from "@/lib/quran-layout";

// One Mus-haf page drawn from the synced layout (stage Q1, A168): 15 lines, each word a glyph of
// that page's colour font (Quran Foundation mushaf 19, QCF V4 tajwid, COLRv1). The glyph codes
// mean nothing without the font, so the page stays hidden until the font is loaded.

export type MushafPageData = {
  page: number;
  fontUrl: string;
  lines: (
    | { kind: "words"; line: number; words: LayoutWord[] }
    | { kind: "surah"; line: number; chapter: number }
    | { kind: "bismillah"; line: number; chapter: number }
    | { kind: "blank"; line: number }
  )[];
  chapters: { id: number; nameArabic: string; nameSimple: string }[];
  bismillah: { fontUrl: string; glyphs: string[] } | null;
};

const familyOf = (url: string) => `qpc-${url.replace(/[^a-zA-Z0-9]/g, "")}`;
const loaded = new Map<string, Promise<void>>();

/** Loads a page font once per address (FontFace API; the address carries the checksum). */
function useFont(url: string | null): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!url) return;
    let alive = true;
    let p = loaded.get(url);
    if (!p) {
      const face = new FontFace(familyOf(url), `url(${url})`, { display: "block" });
      p = face.load().then((f) => {
        document.fonts.add(f);
      });
      p.catch(() => loaded.delete(url));
      loaded.set(url, p);
    }
    p.then(
      () => alive && setReady(true),
      () => alive && setReady(false),
    );
    return () => {
      alive = false;
      setReady(false);
    };
  }, [url]);
  return ready;
}

export type WordClick = { chapter: number; ref: WordRef; charType: string };

export function MushafPage({
  data,
  zoom = 1,
  piece,
  surahHeading,
  onWordClick,
  selectable,
  selected,
}: {
  data: MushafPageData;
  zoom?: number;
  /** The piece being studied: its words are highlighted. */
  piece?: { chapter: number; start: WordRef; end: WordRef } | null;
  /** "Surah {name}" in the interface language, for screen readers. */
  surahHeading: string;
  onWordClick?: (w: WordClick) => void;
  /** Only words of this surah can be chosen (piece editor). */
  selectable?: number;
  selected?: { chapter: number; ref: WordRef } | null;
}) {
  const ready = useFont(data.fontUrl);
  const bismillahReady = useFont(data.bismillah?.fontUrl ?? null);
  const nameOf = (id: number) => data.chapters.find((c) => c.id === id);
  const short = data.lines.length <= 8;

  return (
    <div className={`mushaf${short ? " mushaf-short" : ""}${ready ? "" : " mushaf-loading"}`} style={{ ["--mushaf-zoom" as string]: String(zoom) }} dir="rtl" lang="ar">
      <div className="mushaf-sheet">
        {data.lines.map((l) => {
          if (l.kind === "surah") {
            const c = nameOf(l.chapter);
            return (
              <div key={l.line} className="mushaf-surah" role="heading" aria-level={2} aria-label={surahHeading.replace("{name}", c?.nameSimple ?? "")}>
                <span>سُورَةُ {c?.nameArabic}</span>
              </div>
            );
          }
          if (l.kind === "bismillah") {
            return (
              <div key={l.line} className="mushaf-line mushaf-bismillah" style={bismillahReady && data.bismillah ? { fontFamily: familyOf(data.bismillah.fontUrl) } : undefined}>
                {bismillahReady && data.bismillah ? data.bismillah.glyphs.join(" ") : "بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ"}
              </div>
            );
          }
          if (l.kind === "blank") return <div key={l.line} className="mushaf-line mushaf-blank" />;
          return (
            <div key={l.line} className="mushaf-line" style={{ fontFamily: familyOf(data.fontUrl) }}>
              {l.words.map((w, i) => {
                const [ch, v] = w.verseKey.split(":").map(Number);
                const ref = { verse: v, word: w.position };
                const current = piece && piece.chapter === ch && w.charType === "word" && inPiece(ref, piece.start, piece.end);
                const isSelected = selected && selected.chapter === ch && selected.ref.verse === v && selected.ref.word === w.position;
                const clickable = onWordClick && w.charType === "word" && (selectable === undefined || selectable === ch);
                const cls = `mushaf-word${current ? " is-current" : ""}${isSelected ? " is-selected" : ""}${clickable ? " is-clickable" : ""}`;
                return (
                  <span key={w.wordId + ":" + i}>
                    {i > 0 ? " " : null}
                    {clickable ? (
                      <button type="button" className={cls} onClick={() => onWordClick({ chapter: ch, ref, charType: w.charType })} aria-label={`${w.verseKey}:${w.position}`}>
                        {w.glyph}
                      </button>
                    ) : (
                      <span className={cls} data-key={`${w.verseKey}:${w.position}`}>
                        {w.glyph}
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="mushaf-number">{data.page.toLocaleString("ar-EG")}</p>
    </div>
  );
}
