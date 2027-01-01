export const RELAY_CAPABILITY = "session-relay-1";

export type RelayKind = "session" | "task" | "orchestrator";

export interface RelaySender {
  id: string;
  name: string;
  kind: "session" | "orchestrator";
}

// "later": the receiver is over a limit; the sender tries again.
export interface RelayResult {
  state: "delivered" | "queued" | "failed" | "later";
  why?: string;
}

export const RELAY_ID = /^[A-Za-z0-9-]{1,64}$/;
