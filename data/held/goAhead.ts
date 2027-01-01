import { proxy } from "valtio";

export interface HeldNotice {
  name: string;
  // What the project's command printed: shown as text, never as markup.
  reason: string;
}

export const heldStore = proxy<{ held: HeldNotice | null }>({ held: null });

let answer: ((goAhead: boolean) => void) | null = null;

export function answerHeld(goAhead: boolean): void {
  heldStore.held = null;
  answer?.(goAhead);
  answer = null;
}

const ask = (held: HeldNotice) =>
  new Promise<boolean>((resolve) => {
    answer?.(false);
    answer = resolve;
    heldStore.held = held;
  });

export const heldMessage = (held: HeldNotice) =>
  `Held: ${held.name} says no: ${held.reason}`;

// An action a person takes by hand: when the project's before_acting command
// says no, they're shown why and can send it again to go ahead.
export async function withGoAhead(
  send: (goAhead: boolean) => Promise<Response>
): Promise<Response> {
  const res = await send(false);
  if (res.status !== 409) return res;
  const held = (await res.clone().json()).held as HeldNotice | undefined;
  if (!held) return res;
  if (await ask(held)) return send(true);
  return Response.json({ error: heldMessage(held) }, { status: 409 });
}
