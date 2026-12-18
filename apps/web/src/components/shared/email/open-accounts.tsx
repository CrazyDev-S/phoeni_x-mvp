"use client";

import { Plus } from "lucide-react";
import { useState } from "react";

import { Panel, PanelHead } from "@/components/panel";
import { MailboxEditor } from "@/components/shared/email/mailbox-editor";
import { SEEN, WebmailMark, ago } from "@/components/shared/email/mailboxes";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { type OpenAccount, webmailApp, webmailLabel } from "@/lib/mail";
import { cn } from "@/lib/utils";

const keyOf = (a: OpenAccount) => `${a.provider}:${a.email ?? "?"}`;

/**
 * The webmail accounts open right now in the user's browsers with the PhoeniX
 * extension, not registered yet: each one a click from being an account the
 * portal sends from. Each browser says what it has open on the scheduled check.
 */
export function OpenAccounts({ accounts }: { accounts: OpenAccount[] }) {
  const [registering, setRegistering] = useState<string | null>(null);

  return (
    <Panel>
      <PanelHead
        title="Open in your browsers"
        count={accounts.length || undefined}
      />
      {accounts.length === 0 ? (
        <p className="text-muted-foreground px-3 py-3 text-xs">
          Nothing new is open. Sign in to Gmail or Outlook in a browser with the
          PhoeniX extension, and the account shows up here once its tab has
          loaded (or press Check now), ready to register.
        </p>
      ) : (
        <ul className="divide-y">
          {accounts.map((account) => {
            const key = keyOf(account);
            return (
              <OpenRow
                key={key}
                account={account}
                registering={registering === key}
                onRegister={(on) => setRegistering(on ? key : null)}
              />
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function OpenRow({
  account,
  registering,
  onRegister,
}: {
  account: OpenAccount;
  registering: boolean;
  onRegister: (on: boolean) => void;
}) {
  const [tone, label] = SEEN[account.state];
  const ready = account.state === "ready";

  return (
    <li className={cn("px-3 py-2.5", registering && "bg-muted/40")}>
      <div className="flex items-start gap-3">
        <WebmailMark provider={account.provider} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
            <span className="truncate font-semibold">
              {account.email ?? `${webmailApp(account.provider)} account`}
            </span>
            {account.name && (
              <span className="text-muted-foreground truncate">
                {account.name}
              </span>
            )}
            <StatusBadge tone={tone}>{label}</StatusBadge>
          </p>
          {!account.email && (
            <p className="text-muted-foreground text-xs">
              Its page doesn&apos;t say the address: you type it to register.
            </p>
          )}
          {!ready && account.detail && (
            <p className="text-warning text-xs">{account.detail}</p>
          )}
          <p className="text-muted-foreground flex flex-wrap gap-x-2 text-xs">
            <span>{webmailLabel(account.provider)}</span>
            <span>
              Open in {account.where}, {ago(account.at)}
            </span>
          </p>
        </div>
        {!registering && (
          <Button
            size="xs"
            variant={ready ? "brand" : "outline"}
            className="shrink-0"
            onClick={() => onRegister(true)}
            title="Send emails from this account: written and sent in its own tab"
          >
            <Plus />
            Register
          </Button>
        )}
      </div>
      {registering && (
        <div className="mt-2.5 pl-10">
          <MailboxEditor
            target={{ account }}
            onDone={() => onRegister(false)}
          />
        </div>
      )}
    </li>
  );
}
