// A QR code that scans in either theme: dark modules on white, with a quiet zone, on a 12px
// frame. It scales to its container; give the container a width.

import { useMemo } from "react";
import { renderSVG } from "uqr";
import { cn } from "@/lib/utils";

type Props = {
  value: string;
  /** What it encodes, for screen readers, e.g. "Lightning invoice". */
  label: string;
  className?: string;
};

export function QrCode({ value, label, className }: Props) {
  const svg = useMemo(() => renderSVG(value, { border: 2 }), [value]);
  return (
    <div
      role="img"
      aria-label={`QR code: ${label}`}
      className={cn("rounded-xl bg-white p-2 shadow-[inset_0_0_0_1px_var(--line)] [&_svg]:block [&_svg]:h-auto [&_svg]:w-full", className)}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
