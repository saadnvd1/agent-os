/**
 * What a live (script-running) PDF render may fetch: the same as the artifact
 * preview's CSP allows (https GETs, data: and blob:), minus anything that
 * would reach this machine or its networks. Scripts run on the server's
 * browser here, so the check is made on every request, redirects included.
 */

import dns from "dns/promises";
import net from "net";

export function privateAddress(addr: string): boolean {
  const v = net.isIP(addr);
  if (v === 4) {
    const [a, b] = addr.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (v === 6) {
    const s = addr.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return privateAddress(mapped[1]);
    return (
      s === "::" ||
      s === "::1" ||
      /^f[cd]/.test(s) ||
      /^fe[89ab]/.test(s) ||
      s.startsWith("ff") ||
      s.startsWith("64:ff9b:")
    );
  }
  return true;
}

/** True when a request may go out. Never throws. */
export async function allowedRequest(
  rawUrl: string,
  method: string,
  lookup: (host: string) => Promise<string[]> = async (h) =>
    (await dns.lookup(h, { all: true })).map((r) => r.address)
): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === "data:" || url.protocol === "blob:") return true;
  if (url.protocol === "about:") return url.href === "about:blank";
  if (url.protocol !== "https:" || method !== "GET") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.localhost$|\.local$|\.internal$|\.ts\.net$/i.test(host))
    return false;
  try {
    if (net.isIP(host)) return !privateAddress(host);
    const addrs = await lookup(host);
    return addrs.length > 0 && addrs.every((a) => !privateAddress(a));
  } catch {
    return false;
  }
}
