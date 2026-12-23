"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Element } from "hast";
import { quoteText } from "@/lib/chat/quote-text";
import { CopyButton } from "./CopyButton";

const InQuote = createContext(false);

// A quote in a message, with a button that copies its words. The outermost
// quote owns the button. The right padding keeps it clear of the text.
export function Blockquote({
  node,
  children,
}: {
  node?: Element;
  children?: ReactNode;
}) {
  const nested = useContext(InQuote);
  if (nested || !node) return <blockquote>{children}</blockquote>;
  return (
    <InQuote.Provider value>
      <blockquote className="group/quote relative pr-9">
        {/* Centred on the first line; always shown where nothing hovers. */}
        <CopyButton
          text={quoteText(node)}
          label="Copy quote"
          className="absolute top-[calc(0.5lh-1.125rem)] right-0 not-italic group-hover/quote:opacity-100 focus-visible:opacity-100 md:top-[calc(0.5lh-0.875rem)] [@media(hover:hover)]:opacity-0"
        />
        {children}
      </blockquote>
    </InQuote.Provider>
  );
}
