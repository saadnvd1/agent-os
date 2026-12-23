import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./Markdown";

const copied: string[] = [];
vi.mock("./CopyButton", () => ({
  CopyButton: ({ text, label }: { text: string; label: string }) => {
    if (label === "Copy quote") copied.push(text);
    return null;
  },
}));
vi.mock("next-themes", () => ({ useTheme: () => ({}) }));

const copy = (markdown: string) => {
  renderToStaticMarkup(createElement(Markdown, { text: markdown }));
  return copied;
};

beforeEach(() => {
  copied.length = 0;
});

describe("copying a quote", () => {
  it("drops markdown symbols", () => {
    expect(copy("> *Notes*, **tasks** and `code_blocks`.")).toEqual([
      "Notes, tasks and code_blocks.",
    ]);
  });

  it("leaves out the outer quotation marks", () => {
    expect(copy("> *“Your all-in-one workspace.”*")).toEqual([
      "Your all-in-one workspace.",
    ]);
    copied.length = 0;
    expect(copy('> "Straight marks."')).toEqual(["Straight marks."]);
  });

  it("keeps quotation marks inside the text", () => {
    expect(copy("> “The “best” app”")).toEqual(["The “best” app"]);
    copied.length = 0;
    expect(copy('> "The "best" app"')).toEqual(['The "best" app']);
    copied.length = 0;
    expect(copy("> “One” and “two”")).toEqual(["“One” and “two”"]);
    copied.length = 0;
    expect(copy('> "One" and "two"')).toEqual(['"One" and "two"']);
  });

  it("keeps paragraphs and hard breaks, not source line wraps", () => {
    expect(
      copy("> First\n> second  \n> third\\\n> fourth\n>\n> Fifth")
    ).toEqual(["First second\nthird\nfourth\n\nFifth"]);
  });

  it("puts each list item on its own line", () => {
    expect(
      copy("> Has:\n>\n> - **Notes**\n> - Tasks\n>   - Boards\n\n")
    ).toEqual(["Has:\n\nNotes\nTasks\n  Boards"]);
    copied.length = 0;
    expect(copy("> 3. three\n>\n> 4. four")).toEqual(["3. three\n4. four"]);
  });

  it("gives a nested quote one button, on the outer one", () => {
    expect(copy("> Outer\n>\n> > Inner")).toEqual(["Outer\n\nInner"]);
  });

  it("keeps a code block as written", () => {
    expect(copy("> Run:\n>\n> ```sh\n> a  *b*\n>   c\n> ```")).toEqual([
      "Run:\n\na  *b*\n  c",
    ]);
  });
});
