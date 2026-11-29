-- Whiteboard pages (owner request 2026-11-29). ADDITIVE.
--
-- A teacher opens a fresh page with "+" without wiping the full one, and can go back to any
-- earlier page; the whole class follows. A "PAGE" row records that move in board order: its
-- `page` is the page the board shows from then on (no points). Strokes belong to the page that
-- was showing when they were stored. CLEAR rows from before this change keep their old meaning
-- (close the page, the next stroke starts the following one).

-- AlterEnum
ALTER TYPE "WhiteboardTool" ADD VALUE 'PAGE';

-- How long the stroke took to draw (client stopwatch, pen down to sending it; no client clock is
-- trusted). The replay draws the stroke over that time, ending when the server received it, so
-- the writing keeps pace with the recorded voice instead of appearing only at pen-up.
ALTER TABLE "live_whiteboard_strokes" ADD COLUMN "drawn_ms" INTEGER;
ALTER TABLE public.live_whiteboard_strokes
  ADD CONSTRAINT live_whiteboard_drawn_ms_range CHECK (drawn_ms IS NULL OR (drawn_ms >= 0 AND drawn_ms <= 120000));
