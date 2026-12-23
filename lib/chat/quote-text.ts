import type { Element, ElementContent } from "hast";

// A rendered blockquote as the plain text someone would paste elsewhere.

const BLOCKS = new Set(
  "address blockquote div dl h1 h2 h3 h4 h5 h6 hr ol p pre section table ul".split(
    " "
  )
);

const isElement = (node: ElementContent): node is Element =>
  node.type === "element";

function raw(node: ElementContent): string {
  if (node.type === "text") return node.value;
  return isElement(node) ? node.children.map(raw).join("") : "";
}

function inline(node: ElementContent): string {
  // A newline in the source is shown as a space; only a <br> breaks the line.
  if (node.type === "text") return node.value.replace(/\s*\n\s*/g, " ");
  if (!isElement(node)) return "";
  if (node.tagName === "br") return "\n";
  if (node.tagName === "img") return String(node.properties.alt ?? "");
  return node.children.map(inline).join("");
}

// Inline runs and block children, each on lines of its own.
function flow(nodes: ElementContent[], gap: string): string {
  const out: string[] = [];
  let run = "";
  const flush = () => {
    const text = run.replace(/ *\n */g, "\n").trim();
    if (text) out.push(text);
    run = "";
  };
  for (const node of nodes) {
    if (isElement(node) && BLOCKS.has(node.tagName)) {
      flush();
      const text = block(node);
      if (text) out.push(text);
    } else run += inline(node);
  }
  flush();
  return out.join(gap);
}

function list(node: Element): string {
  let number = Number(node.properties.start ?? 1);
  return node.children
    .filter(isElement)
    .map((item) => {
      const marker = node.tagName === "ol" ? `${number++}. ` : "";
      // Lines under an item (a nested list) sit indented beneath it.
      return marker + flow(item.children, "\n").replace(/\n/g, "\n  ");
    })
    .join("\n");
}

function table(node: Element): string {
  return node.children
    .filter(isElement)
    .flatMap((child) =>
      child.tagName === "tr" ? [child] : child.children.filter(isElement)
    )
    .map((row) =>
      row.children
        .filter(isElement)
        .map((cell) => inline(cell).trim())
        .join("\t")
    )
    .join("\n");
}

function block(node: Element): string {
  if (node.tagName === "ul" || node.tagName === "ol") return list(node);
  if (node.tagName === "table") return table(node);
  if (node.tagName === "pre") return raw(node).replace(/\n$/, "");
  return flow(node.children, "\n\n");
}

// Whether the first and last characters are one pair, not the ends of two
// separate quotations.
function isWrapped(text: string): boolean {
  const open = text[0];
  const close = text.at(-1);
  if (text.length < 2) return false;
  if (!(open === "“" && close === "”") && !(open === '"' && close === '"'))
    return false;
  let depth = 1;
  for (let i = 1; i < text.length - 1; i++) {
    const char = text[i];
    if (char === "“" && open === "“") depth++;
    else if (char === "”" && open === "“") depth--;
    else if (char === '"' && open === '"') {
      // A straight quote opens after a space or bracket and closes otherwise.
      const opens =
        /[\s([{—-]/.test(text[i - 1]!) && !/\s/.test(text[i + 1] ?? " ");
      depth += opens ? 1 : -1;
    }
    if (depth === 0) return false;
  }
  return depth === 1;
}

export function quoteText(quote: Element): string {
  const text = flow(quote.children, "\n\n");
  return isWrapped(text) ? text.slice(1, -1).trim() : text;
}
