import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { copyStyled } from "@/lib/rich-text";

/** Copies a value, and says so for a moment. */
export function CopyButton({ text, label, rich }: { text: string; label: string; rich?: boolean }) {
  const [copied, setCopied] = useState(false);

  function copy() {
    void (rich ? copyStyled(text) : navigator.clipboard.writeText(text)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  }

  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={`Copy ${label}`}
      title={copied ? "Copied" : `Copy ${label}`}
      onClick={copy}
    >
      {copied ? <Check className="text-success" /> : <Copy />}
    </Button>
  );
}
