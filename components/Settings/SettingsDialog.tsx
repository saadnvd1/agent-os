"use client";

import { memo, useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import {
  ArrowLeft,
  Bell,
  ChevronRight,
  ChefHat,
  ClipboardList,
  Clock,
  Cpu,
  GitMerge,
  HeartPulse,
  Layers,
  LayoutGrid,
  Search,
  CircleUser,
  Link2,
  ShieldCheck,
  SlidersHorizontal,
  FlaskConical,
  RefreshCw,
  Smartphone,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AccountsSection } from "@/components/Accounts/AccountsSection";
import { AuditsPanel } from "@/components/Audits/AuditsPanel";
import { HealthPanel } from "@/components/Health/HealthPanel";
import { DevicesPanel } from "@/components/Devices";
import { GlobalMergeSection } from "@/components/Merge/GlobalMergeSection";
import { AgentRolesSection } from "@/components/Models/AgentRolesSection";
import { ModelsSection } from "@/components/Models/ModelsSection";
import { SharedLinksPanel } from "@/components/Shares/SharedLinksPanel";
import { SchedulesPanel } from "@/components/Schedules";
import { UpdatesSection } from "@/components/Updates/UpdatesSection";
import { ExperimentsSection } from "./ExperimentsSection";
import { WorkspaceSettings } from "@/components/Workspaces";
import { useSettingsUrl } from "@/hooks/useSettingsUrl";
import { SETTINGS_SECTIONS, type SettingsSection } from "@/lib/settings-url";
import { cn } from "@/lib/utils";
import { schedulesUiActions } from "@/stores/schedulesUi";
import { RecipesPanel } from "@/components/Recipes";
import { settingsUi, settingsUiActions } from "@/stores/settingsUi";
import { ContextSection } from "./ContextSection";
import { SettingsQueryContext } from "./SettingRow";
import { ApprovalsSection } from "./ApprovalsSection";
import { GeneralSection } from "./GeneralSection";
import {
  NotificationsSection,
  type BrowserNotifications,
} from "./NotificationsSection";

export const SECTION_INFO: Record<
  SettingsSection,
  { label: string; hint: string; icon: LucideIcon }
> = {
  general: {
    label: "General",
    hint: "Your name, alerts, first-run setup",
    icon: SlidersHorizontal,
  },
  merging: {
    label: "Merging",
    hint: "Merge method, branch and worktree clean-up",
    icon: GitMerge,
  },
  approvals: {
    label: "Approvals",
    hint: "No approvals, merge approval, what was approved for you",
    icon: ShieldCheck,
  },
  workspaces: {
    label: "Workspaces",
    hint: "Running task limit",
    icon: LayoutGrid,
  },
  accounts: {
    label: "Claude accounts",
    hint: "Which subscriptions agents run on",
    icon: CircleUser,
  },
  devices: {
    label: "Devices & access",
    hint: "Pairing, passkeys, network",
    icon: Smartphone,
  },
  shares: {
    label: "Shared links",
    hint: "Snapshot links you made, with views, and revoke",
    icon: Link2,
  },
  context: {
    label: "Context",
    hint: "When agents start fresh or compact",
    icon: Layers,
  },
  models: {
    label: "Models",
    hint: "Which model each kind of work runs on, and providers",
    icon: Cpu,
  },
  "agent-roles": {
    label: "Agent roles",
    hint: "Developer, Analyst, Reviewer and Supervisor: a model each, local or cloud",
    icon: Users,
  },
  notifications: {
    label: "Notifications",
    hint: "Sound, browser alerts, your phone",
    icon: Bell,
  },
  recipes: {
    label: "Recipes",
    hint: "Saved jobs you run again, by hand or on a timer",
    icon: ChefHat,
  },
  schedules: {
    label: "Schedules",
    hint: "Work that starts at set times",
    icon: Clock,
  },
  audits: {
    label: "Audits",
    hint: "Where sessions spent tokens and repeated work",
    icon: ClipboardList,
  },
  health: {
    label: "Health",
    hint: "What the watchers caught, thresholds, clean-up, this machine",
    icon: HeartPulse,
  },
  updates: {
    label: "Updates",
    hint: "Version, check for updates, the update banner, tips",
    icon: RefreshCw,
  },
  experiments: {
    label: "Experiments",
    hint: "Try features that aren't finished, and see what they cost",
    icon: FlaskConical,
  },
};

function SectionBody({
  section,
  browser,
}: {
  section: SettingsSection;
  browser: BrowserNotifications;
}) {
  switch (section) {
    case "general":
      return <GeneralSection />;
    case "merging":
      return <GlobalMergeSection />;
    case "approvals":
      return <ApprovalsSection />;
    case "workspaces":
      return <WorkspaceSettings />;
    case "context":
      return <ContextSection />;
    case "models":
      return <ModelsSection />;
    case "accounts":
      return <AccountsSection />;
    case "agent-roles":
      return <AgentRolesSection />;
    case "devices":
      return <DevicesPanel />;
    case "shares":
      return <SharedLinksPanel />;
    case "notifications":
      return <NotificationsSection browser={browser} />;
    case "recipes":
      return <RecipesPanel />;
    case "schedules":
      return <SchedulesPanel />;
    case "audits":
      return <AuditsPanel />;
    case "health":
      return <HealthPanel />;
    case "updates":
      return <UpdatesSection />;
    case "experiments":
      return <ExperimentsSection />;
  }
}

// Sections built from SettingRow, which the search box filters.
const SEARCHABLE: ReadonlySet<SettingsSection> = new Set([
  "context",
  "workspaces",
]);

function SearchableBody({
  section,
  browser,
}: {
  section: SettingsSection;
  browser: BrowserNotifications;
}) {
  const [query, setQuery] = useState("");
  if (!SEARCHABLE.has(section))
    return <SectionBody section={section} browser={browser} />;
  return (
    <SettingsQueryContext.Provider value={query}>
      <div className="relative mb-4">
        <Search className="text-muted-foreground pointer-events-none absolute top-3.5 left-3 size-4 md:top-2.5" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search settings"
          aria-label="Search settings"
          className="bg-input/60 hairline h-11 w-full rounded-xl border-0 pr-3 pl-9 text-base outline-none md:h-9 md:text-sm"
        />
      </div>
      <SectionBody section={section} browser={browser} />
    </SettingsQueryContext.Provider>
  );
}

/**
 * Every AgentOS setting, in one place. Wide screens show the sections beside
 * the open one; a phone shows the list, then the section with a way back.
 */
// Memoised: the page re-renders on every status push.
export const SettingsDialog = memo(function SettingsDialog({
  notifications,
}: {
  notifications: BrowserNotifications;
}) {
  const { open, section } = useSnapshot(settingsUi);
  useSettingsUrl();
  useEffect(() => {
    if (!open) return;
    document.documentElement.setAttribute("data-settings-open", "");
    return () => document.documentElement.removeAttribute("data-settings-open");
  }, [open]);
  // A wide screen always shows a section; a phone shows the list first.
  const shown = section ?? SETTINGS_SECTIONS[0];

  // On a phone the button just pressed (a section, or Back) is hidden by the
  // switch, so focus moves to what replaced it.
  const bodyRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const lastSection = useRef(section);
  useEffect(() => {
    const was = lastSection.current;
    lastSection.current = section;
    if (!open || was === section) return;
    // A wide screen keeps both on show: focus stays where it was.
    if (window.matchMedia?.("(min-width: 768px)").matches) return;
    if (section) bodyRef.current?.focus({ preventScroll: true });
    else
      navRef.current
        ?.querySelector<HTMLElement>(`[data-section="${was}"]`)
        ?.focus({ preventScroll: true });
  }, [open, section]);

  const onOpenChange = (o: boolean) => {
    if (o) return;
    settingsUiActions.close();
    schedulesUiActions.clearDraft();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        // Focus the dialog, not the first section: that may not be the one
        // shown, and its ring would say it was.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          "md:h-[min(85dvh,760px)] md:max-w-3xl",
          // Full screen on a phone, inside the safe areas and above the
          // keyboard (--app-height, like the palette).
          "max-md:inset-x-0 max-md:top-[var(--app-top,0px)] max-md:h-[var(--app-height,100dvh)] max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:pt-[env(safe-area-inset-top)]"
        )}
      >
        <div className="flex min-h-14 shrink-0 items-center gap-1 border-b px-4 md:px-6">
          {section && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="All settings"
              className="-ml-2 h-11 w-11 md:hidden"
              onClick={() => settingsUiActions.show(null)}
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
          )}
          <DialogTitle className="truncate">
            <span className={cn(section && "max-md:hidden")}>Settings</span>
            {section && (
              <span className="md:hidden">{SECTION_INFO[section].label}</span>
            )}
          </DialogTitle>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close settings"
              className="-mr-2 ml-auto h-11 w-11 shrink-0 md:h-8 md:w-8"
            >
              <X className="h-4 w-4" />
            </Button>
          </DialogClose>
          <DialogDescription className="sr-only">
            Every AgentOS setting: merging, workspaces, devices, notifications
            and schedules.
          </DialogDescription>
        </div>

        <div className="flex min-h-0 flex-1">
          <nav
            ref={navRef}
            aria-label="Settings sections"
            className={cn(
              "w-full shrink-0 overflow-y-auto p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:w-56 md:border-r",
              section && "max-md:hidden"
            )}
          >
            <ul className="space-y-0.5">
              {SETTINGS_SECTIONS.map((id) => {
                const { label, hint, icon: Icon } = SECTION_INFO[id];
                const current = id === shown;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      data-section={id}
                      aria-current={current ? "page" : undefined}
                      onClick={() => settingsUiActions.show(id)}
                      className={cn(
                        "hover:bg-muted/60 flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 text-left md:min-h-9 md:py-1.5",
                        current && "md:bg-muted"
                      )}
                    >
                      <Icon className="text-muted-foreground h-4 w-4 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {label}
                        </span>
                        <span className="text-muted-foreground block truncate text-xs md:hidden">
                          {hint}
                        </span>
                      </span>
                      <ChevronRight className="text-muted-foreground h-4 w-4 shrink-0 md:hidden" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          <section
            ref={bodyRef}
            tabIndex={-1}
            aria-label={SECTION_INFO[shown].label}
            className={cn(
              "min-w-0 flex-1 overflow-y-auto px-4 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] outline-none md:px-6",
              !section && "max-md:hidden"
            )}
          >
            <h2 className="mb-4 text-base font-semibold max-md:hidden">
              {SECTION_INFO[shown].label}
            </h2>
            {open && (
              <SearchableBody
                key={shown}
                section={shown}
                browser={notifications}
              />
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
});
