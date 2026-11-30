/**
 * Whiteboard pages (owner request 2026-11-29), shared by the server, the live board and the
 * replay. Rows are in board order. A PAGE row moves the board to its page; a CLEAR row (written
 * before pages existed) closed its page, so the board showed the next one; a stroke stays on its
 * own page and never moves the board.
 */

export type BoardTool = "PEN" | "ERASER" | "CLEAR" | "PAGE";

/** The page the board shows after `row` (1 before anything was written). */
export function pageAfter(row: { tool: BoardTool; page: number } | null | undefined): number {
  if (!row) return 1;
  return row.tool === "CLEAR" ? row.page + 1 : row.page;
}

/** The page shown after the last row, and how many pages the board has. */
export function boardPages(rows: readonly { tool: BoardTool; page: number }[]): { current: number; count: number } {
  const current = pageAfter(rows.at(-1));
  let count = current;
  for (const r of rows) if (r.page > count) count = r.page;
  return { current, count };
}

/** True when the row is ink (drawn on its page) rather than a page move. */
export function isInk(row: { tool: BoardTool }): boolean {
  return row.tool === "PEN" || row.tool === "ERASER";
}

/**
 * What each board page shows (A163): the prepared page (book, notes) named by the FIRST page move
 * to it, or null for a blank page. Pages never moved to (page 1, legacy CLEAR pages) are blank.
 */
export function pageBindings(rows: readonly { tool: BoardTool; page: number; materialPageId?: string | null }[]): Map<number, string | null> {
  const out = new Map<number, string | null>();
  for (const r of rows) if (r.tool === "PAGE" && !out.has(r.page)) out.set(r.page, r.materialPageId ?? null);
  return out;
}
