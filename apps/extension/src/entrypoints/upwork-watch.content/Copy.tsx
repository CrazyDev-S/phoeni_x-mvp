import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { copyStyled } from "@/lib/rich-text";

/** Copies a value, and ticks for a moment. `rich` adds real bold for a mail app. */
export function CopyButton({
  text,
  label,
  rich,
}: {
  text: string;
  label: string;
  rich?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await (rich ? copyStyled(text) : navigator.clipboard.writeText(text));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // The page lost focus; the next click copies.
    }
  };
  return (
    <button
      type="button"
      className="icon"
      data-done={copied}
      onClick={() => void copy()}
      aria-label={label}
      title={label}
    >
      {copied ? <Check /> : <Copy />}
    </button>
  );
}
