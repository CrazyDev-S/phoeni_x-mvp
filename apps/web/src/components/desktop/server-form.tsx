"use client";

import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { API_URL } from "@/lib/api";
import { parseServerAddress, reachable, switchServer } from "@/lib/server-address";

/** The server the desktop app talks to. Only an address that answers is kept. */
export function ServerForm() {
  const [address, setAddress] = useState(API_URL);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    const server = parseServerAddress(address);
    if (!server) {
      setProblem("That is not a server address.");
      return;
    }
    setBusy(true);
    setProblem(undefined);
    if (await reachable(server)) {
      switchServer(server);
      return;
    }
    setProblem(`No PhoeniX server answered at ${server}.`);
    setBusy(false);
  }

  return (
    <form onSubmit={connect}>
      <FormField label="Server" error={problem}>
        {(control) => (
          <div className="flex gap-2">
            <Input
              {...control}
              className="min-w-0 flex-1"
              inputMode="url"
              spellCheck={false}
              autoCapitalize="off"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              Connect
            </Button>
          </div>
        )}
      </FormField>
    </form>
  );
}
