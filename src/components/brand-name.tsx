"use client";

import { usePathname } from "next/navigation";
import { brandTenant } from "@/lib/navigation";

/**
 * The name beside the logo in the top bar: the person's Markaz (the one in the URL when they
 * belong to several), else the app name. The names are loaded server-side and passed in.
 */
export function BrandName({ markaz, fallback }: { markaz: { id: string; name: string }[]; fallback: string }) {
  const pathname = usePathname() ?? "";
  const id = brandTenant(
    pathname,
    markaz.map((m) => m.id),
  );
  return <>{markaz.find((m) => m.id === id)?.name ?? fallback}</>;
}
