/**
 * The share page as a PDF, printed by headless Chromium from the exact HTML
 * the preview shows. One browser is launched lazily, reused, and closed after
 * a quiet spell. Nothing on the page can reach the network: only the inlined
 * markup is rendered.
 */

import fs from "fs";
import path from "path";
import type { Browser, LaunchOptions, Page } from "playwright";
import { ARTIFACT_CSP } from "@/lib/artifacts/serve";
import { allowedRequest } from "./pdfGuard";

const IDLE_MS = 60_000;
const RENDER_MS = 30_000;

const CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** Print-only rules, added here so the HTML download stays as it was. */
const PRINT_CSS = `
@page{margin:16mm 14mm}
html,body{background:#fff!important}
.wrap{max-width:none;padding:0}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
pre code,pre,details.tool pre{white-space:pre-wrap!important;word-break:break-word!important;overflow-wrap:anywhere;overflow:visible;max-height:none}
table{display:table;width:100%;table-layout:auto;overflow-wrap:anywhere}
pre,table,tr,.plan,.error,details.tool{break-inside:avoid-page}
h1,h2,h3,h4{break-after:avoid}
img{max-width:100%;break-inside:avoid}
`;

/**
 * A live page prints as the preview shows it: screen media, its own colours
 * and background. Only pagination is added. The paper margin is padding on
 * the root, because Chromium leaves a real page margin unpainted (white).
 */
const LIVE_CSS = `
@page{margin:0}
html{padding:10mm;box-sizing:border-box;min-height:100vh;-webkit-box-decoration-break:clone;box-decoration-break:clone}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
canvas,svg,figure,img,table,tr,pre{break-inside:avoid-page}
`;

// The preview's CSP without `sandbox` (a meta tag can't carry it).
const LIVE_CSP = ARTIFACT_CSP.split("; ")
  .filter((d) => !d.startsWith("sandbox") && !d.startsWith("frame-ancestors"))
  .join("; ");

// A4 at 96 dpi, so responsive charts size to the page they print on.
const A4_VIEWPORT = { width: 794, height: 1123 };
const MAX_REQUESTS = 200;

/**
 * Playwright's headless shell, which `playwright install
 * chromium-headless-shell` puts beside the full Chromium (same cache folder,
 * the revision the locked package names). Null when it isn't installed.
 */
export function headlessShellPath(chromiumExecutable: string): string | null {
  // <cache>/chromium-<rev>/<platform>/...: the shell's folder has the same <rev>.
  const m = /^(.*)[\\/]chromium-(\d+)[\\/]/.exec(chromiumExecutable);
  if (!m) return null;
  const folder = path.join(m[1], `chromium_headless_shell-${m[2]}`);
  let platform: string | undefined;
  try {
    platform = fs
      .readdirSync(folder)
      .find((d) => d.startsWith("chrome-headless-shell-"));
  } catch {
    return null;
  }
  if (!platform) return null;
  const exe = path.join(
    folder,
    platform,
    process.platform === "win32"
      ? "chrome-headless-shell.exe"
      : "chrome-headless-shell"
  );
  return fs.existsSync(exe) ? exe : null;
}

let found: LaunchOptions | null | undefined;

/** How to launch a browser on this machine, or null when there is none. */
export async function findBrowser(): Promise<LaunchOptions | null> {
  if (found !== undefined) return found;
  const { chromium } = await import("playwright");
  const full = chromium.executablePath();
  const candidates = [headlessShellPath(full), full, ...CHROME_PATHS];
  const path = candidates.find((p) => p && fs.existsSync(p));
  found = path ? { executablePath: path, headless: true } : null;
  return found;
}

export const pdfAvailable = async () => (await findBrowser()) !== null;

/** Test hook: forget the cached lookup and any open browser. */
export async function resetPdfBrowser() {
  found = undefined;
  await closeBrowser();
}

let browser: Promise<Browser> | null = null;
let idle: NodeJS.Timeout | null = null;

async function closeBrowser() {
  if (idle) clearTimeout(idle);
  idle = null;
  const b = browser;
  browser = null;
  if (b) await (await b).close().catch(() => {});
}

async function getBrowser(): Promise<Browser> {
  const opts = await findBrowser();
  if (!opts) throw new Error("No browser to print with on this machine.");
  if (!browser) {
    const { chromium } = await import("playwright");
    const launched = chromium.launch(opts);
    browser = launched;
    launched.then(
      (b) =>
        b.on("disconnected", () => browser === launched && (browser = null)),
      () => {
        if (browser === launched) browser = null;
      }
    );
  }
  return browser;
}

const withPrint = (html: string) =>
  html.includes("</head>")
    ? html.replace("</head>", () => `<style>${PRINT_CSS}</style></head>`)
    : `<style>${PRINT_CSS}</style>${html}`;

const withLive = (html: string) => {
  const head = `<meta http-equiv="Content-Security-Policy" content="${LIVE_CSP}"><style>${LIVE_CSS}</style>`;
  return /<head(\s[^>]*)?>/i.test(html)
    ? html.replace(/<head(\s[^>]*)?>/i, (m) => m + head)
    : `${head}${html}`;
};

/** Waits until the layout holds still across two frames, with a ceiling. */
async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  await page
    .evaluate(
      () =>
        new Promise<void>((resolve) => {
          const done = () => resolve();
          setTimeout(done, 4000);
          const size = () =>
            `${document.documentElement.scrollHeight}x${document.documentElement.scrollWidth}`;
          const frame = () => new Promise((r) => requestAnimationFrame(r));
          (async () => {
            await document.fonts?.ready;
            let last = size();
            let stable = 0;
            while (stable < 2) {
              await frame();
              await new Promise((r) => setTimeout(r, 150));
              const now = size();
              stable = now === last ? stable + 1 : 0;
              last = now;
            }
            done();
          })();
        })
    )
    .catch(() => {});
}

export interface PdfOptions {
  /** Run the page's scripts and fetch its public https assets, as the preview does. */
  live?: boolean;
  /** The colour scheme the preview was showing; dark when unset. */
  colorScheme?: "light" | "dark";
}

/** The page printed to an A4 PDF. */
export async function renderPdf(
  html: string,
  opts: PdfOptions = {}
): Promise<Buffer> {
  const b = await getBrowser();
  if (idle) clearTimeout(idle);
  const live = opts.live === true;
  const scheme = live ? (opts.colorScheme ?? "dark") : "light";
  const ctx = await b.newContext({
    javaScriptEnabled: live,
    colorScheme: scheme,
    reducedMotion: live ? "reduce" : undefined,
    viewport: live ? A4_VIEWPORT : undefined,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await ctx.setOffline(!live);
    if (live) {
      let count = 0;
      await ctx.route("**/*", async (route) => {
        const req = route.request();
        if (
          ++count > MAX_REQUESTS ||
          !(await allowedRequest(req.url(), req.method()))
        )
          return route.abort("blockedbyclient");
        return route.continue();
      });
    }
    const page = await ctx.newPage();
    page.setDefaultTimeout(RENDER_MS);
    await page.emulateMedia({
      media: live ? "screen" : "print",
      colorScheme: scheme,
      reducedMotion: live ? "reduce" : undefined,
    });
    const work = (async () => {
      await page.setContent(live ? withLive(html) : withPrint(html), {
        waitUntil: "load",
      });
      if (live) await settle(page);
      return Buffer.from(
        await page.pdf({
          format: "A4",
          printBackground: true,
          preferCSSPageSize: true,
        })
      );
    })();
    work.catch(() => {});
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("The page took too long to print.")),
        RENDER_MS + 5000
      );
    });
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
    await ctx.close().catch(() => {});
    idle = setTimeout(() => void closeBrowser(), IDLE_MS);
    idle.unref();
  }
}
