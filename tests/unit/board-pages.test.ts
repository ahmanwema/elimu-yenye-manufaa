import { describe, expect, it } from "vitest";
import { boardPages, pageBindings } from "@/lib/board-pages";

describe("board pages", () => {
  it("a board page shows what its FIRST page move named (A163); others are blank", () => {
    const rows = [
      { tool: "PEN" as const, page: 1 },
      { tool: "PAGE" as const, page: 2, materialPageId: "book-p47" },
      { tool: "PAGE" as const, page: 3, materialPageId: null },
      { tool: "PAGE" as const, page: 2, materialPageId: "book-p47" },
      { tool: "PEN" as const, page: 2 },
    ];
    const b = pageBindings(rows);
    expect(b.get(1)).toBeUndefined(); // never moved to: blank
    expect(b.get(2)).toBe("book-p47");
    expect(b.get(3)).toBeNull();
    expect(boardPages(rows)).toEqual({ current: 2, count: 3 });
  });
});
