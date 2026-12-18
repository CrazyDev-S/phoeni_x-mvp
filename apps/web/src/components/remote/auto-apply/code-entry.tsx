"use client";

import { Mail } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

/** Paste the email verification code so the backend can enter it into the form. */
export function CodeEntry({ pending, onSubmit }: { pending: boolean; onSubmit: (code: string) => void }) {
  const [code, setCode] = useState("");
  const send = () => code.trim() && !pending && onSubmit(code.trim());
  return (
    <div className="space-y-3 p-4">
      <div className="flex items-start gap-2.5">
        <Mail className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="space-y-1">
          <p className="text-sm font-medium">Check your email for a verification code</p>
          <p className="text-muted-foreground text-xs leading-relaxed">
            The site sent a one-time code to your email. Paste it here and the AI will enter it into the form.
          </p>
        </div>
      </div>
      <div className="flex gap-2">
        <Input
          className="min-w-0 flex-1 font-mono tracking-widest"
          placeholder="e.g. 46333190"
          value={code}
          disabled={pending}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
        />
        <Button variant="brand" disabled={!code.trim() || pending} onClick={send}>
          {pending && <Spinner />}
          {pending ? "Submitting…" : "Submit"}
        </Button>
      </div>
    </div>
  );
}
