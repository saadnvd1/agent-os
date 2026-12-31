"use client";

import type { AccountWindows } from "@/lib/usage/windows";
import { WindowCard } from "./WindowCard";

// Each account's rolling windows. A window one reports and another doesn't
// says so rather than looking broken.
export function AccountLimits({ accounts }: { accounts?: AccountWindows[] }) {
  const list = accounts ?? [undefined];
  return (
    <div className="space-y-3">
      {list.map((a) => {
        const reports = !!(a?.fiveHour || a?.sevenDay);
        const missing = reports ? "Not reported" : undefined;
        return (
          <section
            key={a?.id ?? "loading"}
            aria-label={a ? `${a.name} limits` : "Limits"}
            className="grid grid-cols-2 gap-2"
          >
            {a && list.length > 1 && (
              <h3 className="col-span-2 text-sm font-medium">
                {a.name}
                {!a.enabled && (
                  <span className="text-muted-foreground font-normal">
                    {" "}
                    · off
                  </span>
                )}
              </h3>
            )}
            <WindowCard
              label="5-hour window"
              window={a?.fiveHour}
              missing={missing}
            />
            <WindowCard
              label="Weekly window"
              window={a?.sevenDay}
              missing={missing}
            />
            {a?.note && (
              <p className="text-muted-foreground col-span-2 text-xs break-words">
                {a.note}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
