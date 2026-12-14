"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { inPiece, mushafPaletteName, mushafPaletteRule, type LayoutWord, type WordRef } from "@/lib/quran-layout";

// One Mus-haf page drawn from the synced layout (stage Q1, A168): 15 lines, each word a glyph of
// that page's colour font (Quran Foundation mushaf 19, QCF V4 tajwid; COLR colour layers). The glyph
// codes mean nothing without the font, so the page stays hidden until the font is loaded. Each font
// gets a palette that hides the waqf frames (palette entry 14, see mushafPaletteRule).
//
// The glyph widths differ from one page font to the next, so at one fixed size some pages' lines
// are wider than the sheet. Once the fonts are in, the widest line is measured and the whole page's
// type is scaled down by that one factor (--mushaf-fit): every line keeps the same size, as in print.
// All sizes are in container units, so the factor does not depend on the screen width.
//
// Zoomed in (zoom > 1), the 15 printed lines give way to one flowing text: the words grow and wrap
// onto more lines inside the same width, so the reader scrolls down, never sideways.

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

/** Adds the font's palette rule once (a <style> the page owns; rules are built from a checked name). */
function addPalette(family: string) {
  const id = "mushaf-palettes";
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("style");
    el.id = id;
    document.head.appendChild(el);
  }
  const rule = mushafPaletteRule(family);
  if (!el.textContent?.includes(rule)) el.textContent = (el.textContent ?? "") + rule + "\n";
}

/** The font family and its palette, for a line drawn in that font. */
const fontStyle = (url: string) => ({ fontFamily: familyOf(url), fontPalette: mushafPaletteName(familyOf(url)) });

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
        addPalette(familyOf(url));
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
  children,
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
  /** Drawn over the sheet (the halaqa's mistake marks): positioned in the sheet's own box. */
  children?: ReactNode;
}) {
  const ready = useFont(data.fontUrl);
  const bismillahReady = useFont(data.bismillah?.fontUrl ?? null);
  const sheetRef = useRef<HTMLDivElement>(null);
  /** Zoomed in, the page reflows: bigger words wrap onto more lines instead of widening the page. */
  const flow = zoom > 1;
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    sheet.style.setProperty("--mushaf-fit", "1");
    if (!ready || flow) return;
    let widest = 1;
    for (const line of sheet.querySelectorAll<HTMLElement>(".mushaf-line:not(.mushaf-blank)")) {
      const room = line.getBoundingClientRect().width;
      const range = document.createRange();
      range.selectNodeContents(line);
      const used = range.getBoundingClientRect().width;
      if (room > 0) widest = Math.max(widest, used / room);
    }
    if (widest > 1.001) sheet.style.setProperty("--mushaf-fit", String(Math.floor((1 / widest) * 1000) / 1000));
  }, [ready, bismillahReady, data, flow]);
  const nameOf = (id: number) => data.chapters.find((c) => c.id === id);
  const short = data.lines.length <= 8;

  const renderWords = (words: LayoutWord[]) =>
    words.map((w, i) => {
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
    });

  // Zoomed in, the words of consecutive lines flow as one paragraph that wraps inside the sheet.
  type Block = { key: string; kind: "surah"; chapter: number } | { key: string; kind: "bismillah"; chapter: number } | { key: string; kind: "flow"; words: LayoutWord[] };
  const blocks: Block[] = [];
  if (flow) {
    for (const l of data.lines) {
      if (l.kind === "words") {
        const last = blocks.at(-1);
        if (last?.kind === "flow") last.words.push(...l.words);
        else blocks.push({ key: `f${l.line}`, kind: "flow", words: [...l.words] });
      } else if (l.kind !== "blank") blocks.push({ key: `l${l.line}`, kind: l.kind, chapter: l.chapter });
    }
  }

  const surah = (key: string | number, chapter: number) => {
    const c = nameOf(chapter);
    return (
      <div key={key} className="mushaf-surah" role="heading" aria-level={2} aria-label={surahHeading.replace("{name}", c?.nameSimple ?? "")}>
        <span>سُورَةُ {c?.nameArabic}</span>
      </div>
    );
  };
  const bismillah = (key: string | number, className: string) => (
    <div key={key} className={className} style={bismillahReady && data.bismillah ? fontStyle(data.bismillah.fontUrl) : undefined}>
      {bismillahReady && data.bismillah ? data.bismillah.glyphs.join(" ") : "بِسۡمِ ٱللَّهِ ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ"}
    </div>
  );

  return (
    <div className={`mushaf${short ? " mushaf-short" : ""}${flow ? " mushaf-zoomed" : ""}${ready ? "" : " mushaf-loading"}`} style={{ ["--mushaf-zoom" as string]: String(zoom) }} dir="rtl" lang="ar">
      <div className="mushaf-sheet" ref={sheetRef}>
        {flow
          ? blocks.map((b) =>
              b.kind === "surah" ? surah(b.key, b.chapter) : b.kind === "bismillah" ? bismillah(b.key, "mushaf-flow mushaf-bismillah") : (
                <p key={b.key} className="mushaf-flow" style={fontStyle(data.fontUrl)}>
                  {renderWords(b.words)}
                </p>
              ),
            )
          : data.lines.map((l) => {
              if (l.kind === "surah") return surah(l.line, l.chapter);
              if (l.kind === "bismillah") return bismillah(l.line, "mushaf-line mushaf-bismillah");
              if (l.kind === "blank") return <div key={l.line} className="mushaf-line mushaf-blank" />;
              return (
                <div key={l.line} className="mushaf-line" style={fontStyle(data.fontUrl)}>
                  {renderWords(l.words)}
                </div>
              );
            })}
        {children}
      </div>
      <p className="mushaf-number">{data.page.toLocaleString("ar-EG")}</p>
    </div>
  );
}
