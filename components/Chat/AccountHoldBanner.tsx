"use client";

import { Hourglass } from "lucide-react";
import { useSessionsQuery } from "@/data/sessions";

const clock = (at: number) =>
  new Date(at).toLocaleString("en-US", {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });

// Above the composer while no Claude account has room for the session.
export function AccountHoldBanner({ sessionId }: { sessionId: string }) {
  const { data } = useSessionsQuery();
  const session = data?.sessions.find((s) => s.id === sessionId);
  if (!session?.account_hold) return null;
  return (
    <section
      aria-label="Waiting for an account"
      className="bg-card popover-surface mb-2 flex min-h-11 items-center gap-2 rounded-2xl px-3 py-1.5"
    >
      <Hourglass
        aria-hidden
        className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
      />
      <p className="min-w-0 flex-1 text-sm">
        {session.account_hold}
        <span className="text-muted-foreground block text-xs">
          {session.account_hold_until
            ? `It resumes by itself ${clock(session.account_hold_until)}.`
            : "It resumes by itself once one has room."}{" "}
          Messages you send now are held until then.
        </span>
      </p>
    </section>
  );
}
