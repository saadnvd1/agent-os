"use client";

import { SettingBlock, SettingSection } from "@/components/Settings/SettingRow";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { useLinkedAccountsQuery } from "@/data/accounts";
import type { LinkedAccounts as Machine } from "@/lib/accounts/linked";
import type { SummaryWindow } from "@/lib/accounts/summary";

const when = (at: number) =>
  new Date(at).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const WINDOW = { five_hour: "5-hour", seven_day: "Weekly" };

const seen = (w: SummaryWindow) =>
  `${WINDOW[w.window]} ${Math.round(w.pct)}% as of ${when(w.sampledAt)}`;

// Settings > Claude accounts: what each linked machine has. Changed there.
export function LinkedAccounts() {
  const { data, isPending, error } = useLinkedAccountsQuery();
  if (isPending) return <ShimmeringLoader className="mt-4 h-20 w-full" />;
  if (error)
    return <p className="text-destructive mt-4 text-sm">{error.message}</p>;
  if (!data.length) return null;
  return (
    <div className="mt-6">
      {data.map((m) => (
        <MachineAccounts key={m.hostId} machine={m} />
      ))}
    </div>
  );
}

function MachineAccounts({ machine: m }: { machine: Machine }) {
  return (
    <SettingSection
      title={`On ${m.hostName}`}
      help="Change these on that machine."
    >
      <SettingBlock id={`linked-accounts-${m.hostId}`}>
        {m.problem && (
          <p className="text-muted-foreground text-xs">{m.problem}</p>
        )}
        <ul className="divide-border divide-y">
          {m.accounts.map((a, i) => (
            <li key={i} className="py-2 text-sm break-words first:pt-0">
              {a.name}
              {!a.enabled && (
                <span className="text-muted-foreground"> · off</span>
              )}
              <span className="text-muted-foreground block text-xs">
                {a.windows.length
                  ? a.windows.map(seen).join(" · ")
                  : "No use seen yet"}
              </span>
            </li>
          ))}
          {m.events.map((e, i) => (
            <li key={`event-${i}`} className="py-2 text-xs break-words">
              {e.account} filled up · {when(e.at)}
              <span className="text-muted-foreground block">
                {[
                  e.moved > 0 && `moved ${e.moved}`,
                  e.held > 0 && `held ${e.held}`,
                ]
                  .filter(Boolean)
                  .join(", ")}
                {e.resetsAt ? ` · resets ${when(e.resetsAt)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </SettingBlock>
    </SettingSection>
  );
}
