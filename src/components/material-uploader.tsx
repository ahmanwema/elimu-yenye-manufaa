"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { createLessonMaterialAction, finishMaterialPagesAction, reserveMaterialPagesAction } from "@/server/actions/lesson-materials";

/**
 * Lesson preparation (A163): the teacher picks a PDF book or pictures of notes. THIS browser turns
 * every page into one picture and uploads it through a short-lived signed link; the PDF itself
 * never leaves the device. Students' phones later load only the page being shown.
 */

export type UploaderLabels = {
  heading: string;
  title: string;
  file: string;
  fileHint: string;
  upload: string;
  preparing: string;
  progress: string;
  done: string;
  tooBig: string;
  tooManyPages: string;
  notPdf: string;
  failed: string;
};

const MAX_PDF_BYTES = 30 * 1024 * 1024;
const MAX_PAGES = 300;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const BATCH = 10;
/** Width of a page picture: sharp enough to zoom into small Arabic text with tashkil on a phone. */
const PDF_WIDTH = 1400;
const IMAGE_MAX_WIDTH = 1600;
const MAX_HEIGHT = 8192;

type Rendered = { pageNo: number; blob: Blob; width: number; height: number };

async function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  const as = (type: string, q: number) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, q));
  // WebP where the browser can write it (Safari cannot: it gives PNG back), else JPEG.
  for (const q of [0.82, 0.7, 0.55]) {
    let b = await as("image/webp", q);
    if (!b || b.type !== "image/webp") b = await as("image/jpeg", q + 0.05);
    if (b && b.size <= MAX_PAGE_BYTES) return b;
  }
  throw new Error("page too large");
}

function canvasOf(width: number, height: number) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.fillStyle = "#ffffff"; // a page with no background of its own reads as paper, not black
  ctx.fillRect(0, 0, width, height);
  return { c, ctx };
}

/** Fits width × height inside the limits, keeping the shape. */
function fit(w: number, h: number, maxW: number) {
  const s = Math.min(maxW / w, MAX_HEIGHT / h, 4096 / w);
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)), scale: s };
}

/** A server step that can fail once on a dropped connection; reserving and finishing are safe to repeat. */
async function retry<T extends { status: string; code?: string }>(step: () => Promise<T>): Promise<T> {
  let last: T | null = null;
  for (let tries = 0; tries < 3; tries++) {
    last = await step().catch(() => null);
    // Only an unexpected failure is worth repeating; a refusal (forbidden, invalid_state, …) stays one.
    if (last && (last.status === "ok" || last.code !== "error")) return last;
    await new Promise((r) => setTimeout(r, 800 * (tries + 1)));
  }
  return last ?? ({ status: "error", code: "error" } as T);
}

async function openPdf(file: File) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  return pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
}

export function MaterialUploader({ classId, labels }: { classId: string; labels: UploaderLabels }) {
  const router = useRouter();
  const titleRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [share, setShare] = useState(0);

  const onFiles = (files: FileList | null) => {
    const f = files?.[0];
    if (f && titleRef.current && !titleRef.current.value) titleRef.current.value = f.name.replace(/\.[^.]+$/, "").slice(0, 200);
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const files = [...((form.elements.namedItem("files") as HTMLInputElement).files ?? [])];
    const title = (titleRef.current?.value ?? "").trim();
    if (files.length === 0 || !title) return;
    const pdf = files.length === 1 && (files[0].type === "application/pdf" || /\.pdf$/i.test(files[0].name)) ? files[0] : null;
    if (!pdf && files.some((f) => !f.type.startsWith("image/"))) return setStatus({ text: labels.notPdf, error: true });
    if (pdf && pdf.size > MAX_PDF_BYTES) return setStatus({ text: labels.tooBig, error: true });
    if (!pdf && files.length > MAX_PAGES) return setStatus({ text: labels.tooManyPages, error: true });

    setBusy(true);
    setShare(0);
    setStatus({ text: labels.preparing });
    try {
      // Pictures go in the order of their names (photo_1, photo_2, … photo_10).
      const images = pdf ? [] : files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const doc = pdf ? await openPdf(pdf) : null;
      const total = doc ? doc.numPages : images.length;
      if (total > MAX_PAGES) {
        setStatus({ text: labels.tooManyPages, error: true });
        return;
      }

      const render = async (pageNo: number): Promise<Rendered> => {
        if (doc) {
          const page = await doc.getPage(pageNo);
          const base = page.getViewport({ scale: 1 });
          const { width, height, scale } = fit(base.width, base.height, PDF_WIDTH);
          const { c, ctx } = canvasOf(width, height);
          await page.render({ canvas: c, canvasContext: ctx, viewport: page.getViewport({ scale }) }).promise;
          page.cleanup();
          return { pageNo, blob: await encode(c), width, height };
        }
        const bitmap = await createImageBitmap(images[pageNo - 1], { imageOrientation: "from-image" });
        const { width, height } = fit(bitmap.width, bitmap.height, IMAGE_MAX_WIDTH);
        const { c, ctx } = canvasOf(width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close();
        return { pageNo, blob: await encode(c), width, height };
      };

      const created = await createLessonMaterialAction({ classId, title, sourceKind: pdf ? "PDF" : "IMAGES", pageCount: total });
      if (created.status !== "ok" || !created.data) throw new Error(created.status === "error" ? created.code : "error");
      const { materialId } = created.data;

      let done = 0;
      for (let first = 1; first <= total; first += BATCH) {
        const nos = Array.from({ length: Math.min(BATCH, total - first + 1) }, (_, i) => first + i);
        const pages: Rendered[] = [];
        for (const n of nos) pages.push(await render(n));
        const mimeOf = (b: Blob) => (b.type === "image/webp" || b.type === "image/png" ? b.type : "image/jpeg");
        const reserved = await retry(() => reserveMaterialPagesAction({ materialId, pages: pages.map((p) => ({ pageNo: p.pageNo, mimeType: mimeOf(p.blob), width: p.width, height: p.height })) }));
        if (reserved.status !== "ok" || !reserved.data) throw new Error("reserve");
        const urls = new Map(reserved.data.map((r) => [r.pageNo, r.uploadUrl]));
        // A few uploads at a time.
        const queue = pages.filter((p) => urls.has(p.pageNo));
        await Promise.all(
          Array.from({ length: 3 }, async () => {
            for (let p = queue.shift(); p; p = queue.shift()) {
              let ok = false;
              for (let tries = 0; tries < 3 && !ok; tries++) {
                const put = await fetch(urls.get(p.pageNo)!, { method: "PUT", headers: { "content-type": mimeOf(p.blob) }, body: p.blob }).catch(() => null);
                ok = Boolean(put?.ok);
              }
              if (!ok) throw new Error("upload");
            }
          }),
        );
        const finished = await retry(() => finishMaterialPagesAction({ materialId, pageNos: nos }));
        if (finished.status !== "ok" || !finished.data) throw new Error("finish");
        done = finished.data.done;
        setShare(done / total);
        setStatus({ text: labels.progress.replace("{done}", String(done)).replace("{total}", String(total)) });
      }
      await doc?.destroy();
      setStatus({ text: labels.done });
      form.reset();
      router.refresh();
    } catch {
      setStatus({ text: labels.failed, error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack material-uploader" onSubmit={submit}>
      <h3>{labels.heading}</h3>
      <label className="field">
        <span>{labels.file}</span>
        <input name="files" type="file" accept="application/pdf,.pdf,image/*" multiple required disabled={busy} onChange={(e) => onFiles(e.target.files)} />
        <small className="muted">{labels.fileHint}</small>
      </label>
      <label className="field">
        <span>{labels.title}</span>
        <input ref={titleRef} name="title" type="text" maxLength={200} required disabled={busy} />
      </label>
      <div className="row">
        <button type="submit" className="button button-primary" disabled={busy}>
          {labels.upload}
        </button>
      </div>
      {busy ? <progress className="material-progress" max={1} value={share} /> : null}
      {status ? (
        <p role="status" className={status.error ? "form-error" : "muted"}>
          {status.text}
        </p>
      ) : null}
    </form>
  );
}
