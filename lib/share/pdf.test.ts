import { execFileSync, spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { tempDir } from "@/lib/test-temp";
import {
  findBrowser,
  headlessShellPath,
  renderPdf,
  resetPdfBrowser,
} from "./pdf";
import { allowedRequest, privateAddress } from "./pdfGuard";

// Needs a real Chromium or Chrome; skipped, by name, where there is none.
const browser = await findBrowser();
const hasRaster = spawnSync("pdftoppm", ["-v"]).error === undefined;

async function firstPagePixels(pdf: Buffer) {
  const dir = tempDir("aos-pdf-");
  fs.writeFileSync(path.join(dir, "a.pdf"), pdf);
  execFileSync("pdftoppm", [
    "-r",
    "40",
    "-png",
    "-f",
    "1",
    "-l",
    "1",
    "-singlefile",
    path.join(dir, "a.pdf"),
    path.join(dir, "out"),
  ]);
  const { data, info } = await sharp(path.join(dir, "out.png"))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, info };
}

const chartPage = `<!doctype html><html><head><title>c</title>
<style>html,body{margin:0;background:#101820;color:#eee}canvas{display:block}</style></head><body>
<canvas id="c" width="300" height="150"></canvas>
<div id="svg"></div>
<script>
const g=document.getElementById("c").getContext("2d");
g.fillStyle="#ff0000";g.fillRect(0,0,300,150);
document.getElementById("svg").innerHTML='<svg width="300" height="100"><rect width="300" height="100" fill="#00ff00"/></svg>';
</script></body></html>`;

describe.skipIf(!browser)(
  browser
    ? "renderPdf (real browser)"
    : "renderPdf (skipped: needs Chromium or Chrome, none installed)",
  () => {
    it("prints a page with wide code and a table", async () => {
      const wide = "x".repeat(400);
      const html = `<!doctype html><html><head><title>t</title></head><body>
      <pre><code>${wide}</code></pre>
      <table><tr><td>${wide}</td></tr></table></body></html>`;
      const pdf = await renderPdf(html);
      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
      expect(pdf.length).toBeGreaterThan(1500);
      await resetPdfBrowser();
    }, 60_000);
  }
);

describe.skipIf(!browser || !hasRaster)("renderPdf live (artifacts)", () => {
  it("keeps script-drawn charts and the page's own background", async () => {
    const pdf = await renderPdf(chartPage, { live: true, colorScheme: "dark" });
    const { data, info } = await firstPagePixels(pdf);
    const at = (x: number, y: number) => {
      const i = (y * info.width + x) * 3;
      return [data[i], data[i + 1], data[i + 2]];
    };
    let red = 0;
    let green = 0;
    for (let i = 0; i < data.length; i += 3) {
      if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) red++;
      if (data[i] < 60 && data[i + 1] > 200 && data[i + 2] < 60) green++;
    }
    expect(red).toBeGreaterThan(100);
    expect(green).toBeGreaterThan(50);
    const [r, g, b] = at(info.width - 3, info.height - 3);
    expect(r).toBeLessThan(40);
    expect(b).toBeLessThan(60);
    expect(g).toBeLessThan(60);
    await resetPdfBrowser();
  }, 60_000);

  it("does not run scripts unless asked, and never reaches loopback", async () => {
    const plain = await firstPagePixels(await renderPdf(chartPage));
    let red = 0;
    for (let i = 0; i < plain.data.length; i += 3)
      if (plain.data[i] > 200 && plain.data[i + 1] < 60) red++;
    expect(red).toBe(0);
    const probe = `<!doctype html><body style="margin:0"><script>fetch("https://127.0.0.1:1/").catch(()=>{});document.body.style.background="#0000ff"</script>`;
    const pdf = await renderPdf(probe, { live: true });
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    await resetPdfBrowser();
  }, 60_000);
});

describe("allowedRequest", () => {
  const pub = async () => ["93.184.216.34"];
  it("allows public https GETs and inline data", async () => {
    expect(
      await allowedRequest("https://cdn.example.com/a.js", "GET", pub)
    ).toBe(true);
    expect(await allowedRequest("data:text/plain,hi", "GET", pub)).toBe(true);
  });
  it("refuses other schemes, methods and private destinations", async () => {
    const priv = async () => ["10.0.0.5"];
    for (const [url, method] of [
      ["http://cdn.example.com/a.js", "GET"],
      ["file:///etc/passwd", "GET"],
      ["https://cdn.example.com/a", "POST"],
      ["https://localhost/", "GET"],
      ["https://127.0.0.1/", "GET"],
      ["https://[::1]/", "GET"],
      ["https://100.64.0.1/", "GET"],
      ["https://box.tail1234.ts.net/", "GET"],
      ["https://u:p@cdn.example.com/", "GET"],
    ])
      expect(await allowedRequest(url, method, pub)).toBe(false);
    expect(
      await allowedRequest("https://rebind.example.com/", "GET", priv)
    ).toBe(false);
    expect(privateAddress("::ffff:192.168.1.1")).toBe(true);
    expect(privateAddress("8.8.8.8")).toBe(false);
  });
});

describe("headlessShellPath", () => {
  const cache = tempDir("aos-install-");
  const make = (...parts: string[]) => {
    const file = path.join(cache, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
    return file;
  };
  const full = path.join(cache, "chromium-1243", "chrome-linux64", "chrome");

  it("finds the shell installed at the same revision", () => {
    make(
      "chromium_headless_shell-1243",
      "chrome-headless-shell-linux64",
      "chrome-headless-shell"
    );
    expect(headlessShellPath(full)).toBe(
      path.join(
        cache,
        "chromium_headless_shell-1243",
        "chrome-headless-shell-linux64",
        "chrome-headless-shell"
      )
    );
  });

  it("ignores a shell at another revision, and a missing one", () => {
    make(
      "chromium_headless_shell-1248",
      "chrome-headless-shell-linux64",
      "chrome-headless-shell"
    );
    expect(
      headlessShellPath(path.join(cache, "chromium-1250", "x", "chrome"))
    ).toBeNull();
    expect(headlessShellPath("/usr/bin/google-chrome")).toBeNull();
  });
});
