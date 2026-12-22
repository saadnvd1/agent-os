import { TipButton } from "@/components/Tips";
import { WhatsNewButton } from "@/components/WhatsNew";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ShortcutsButton } from "@/components/Shortcuts/ShortcutsButton";

export function SidebarFooter() {
  return (
    <div className="mt-auto px-3 pt-2 pb-3">
      <div className="flex items-center justify-between">
        <span className="label-mono text-muted-foreground">Theme</span>
        <div className="flex items-center">
          <ShortcutsButton />
          <TipButton />
          <WhatsNewButton />
          <ThemeToggle />
        </div>
      </div>
    </div>
  );
}
