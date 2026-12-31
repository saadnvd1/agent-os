"use client";

import { useState } from "react";
import { LinkedAccounts } from "./LinkedAccounts";
import { SettingBlock, SettingSection } from "@/components/Settings/SettingRow";
import { SwitchSetting } from "@/components/Settings/settings-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import {
  useAccountMutations,
  useAccountSpillQuery,
  useAccountsQuery,
} from "@/data/accounts";
import {
  MAIN_ACCOUNT,
  type AccountEvent,
  type AccountView,
} from "@/lib/accounts/types";

const BUTTON = "h-11 md:h-9";
const FIELD = "h-11 md:h-9";

// Settings > Claude accounts: which subscriptions agents can run on.
export function AccountsSection() {
  const { data: accounts, isPending, error } = useAccountsQuery();
  const [adding, setAdding] = useState(false);
  if (isPending)
    return (
      <div className="space-y-2">
        <ShimmeringLoader className="h-24 w-full" />
        <ShimmeringLoader className="h-24 w-full" />
      </div>
    );
  if (error) return <p className="text-destructive text-sm">{error.message}</p>;
  return (
    <div>
      <p className="text-muted-foreground mb-4 text-sm">
        A workspace&apos;s Claude agents start on its home account, chosen under
        Workspaces, and can move when it&apos;s nearly full. Turning an account
        off stops new starts in its workspaces.
      </p>
      <SpillSetting several={accounts.length > 1} />
      {accounts.map((a) => (
        <AccountCard key={a.id} account={a} several={accounts.length > 1} />
      ))}
      {adding ? (
        <SettingSection
          title="Add an account"
          help="AgentOS stores where the token is kept, never the token itself. Make one with `claude setup-token`, signed in as that account."
        >
          <AccountForm onDone={() => setAdding(false)} />
        </SettingSection>
      ) : (
        <Button className={BUTTON} onClick={() => setAdding(true)}>
          Add an account
        </Button>
      )}
      <LinkedAccounts />
    </div>
  );
}

const when = (at: number) =>
  new Date(at).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const sessions = (n: number) => `${n} session${n === 1 ? "" : "s"}`;

function eventCounts(e: AccountEvent): string {
  const did = [
    e.moved > 0 && `moved ${sessions(e.moved)}`,
    e.held > 0 && `held ${sessions(e.held)}`,
  ].filter(Boolean);
  return did.join(", ");
}

// The switch for all of it, and the accounts that filled up lately.
function SpillSetting({ several }: { several: boolean }) {
  const { data, isPending } = useAccountSpillQuery();
  const { setSpill } = useAccountMutations();
  if (isPending) return <ShimmeringLoader className="mb-4 h-20 w-full" />;
  if (!data) return null;
  return (
    <SettingSection title="When an account is nearly full">
      <SwitchSetting
        id="account-spill"
        label="Move to another account"
        help={
          several
            ? "Claude sessions carry on, same conversation, on an account with room. With none, they wait for a reset."
            : "Add a second account for sessions to move to. Until then they wait for a reset."
        }
        checked={data.spill}
        onSave={(on) => setSpill.mutateAsync(on)}
        undoable
      />
      {data.events.length > 0 && (
        <SettingBlock id="account-events">
          <ul className="divide-border divide-y">
            {data.events.map((e) => (
              <li
                key={e.id}
                className="py-2 text-xs break-words first:pt-0 last:pb-0"
              >
                {e.account} filled up · {when(e.at)}
                <span className="text-muted-foreground block">
                  {eventCounts(e)}
                  {e.resetsAt && ` · resets ${when(e.resetsAt)}`}
                </span>
              </li>
            ))}
          </ul>
        </SettingBlock>
      )}
    </SettingSection>
  );
}

function AccountCard({
  account: a,
  several,
}: {
  account: AccountView;
  several: boolean;
}) {
  const { update, remove, check } = useAccountMutations();
  const [editing, setEditing] = useState(false);
  const main = a.id === MAIN_ACCOUNT;
  const used = a.workspaces.map((w) => w.name).join(", ");
  const problem =
    check.data && !check.data.ok ? check.data.error : remove.error?.message;
  return (
    <SettingSection title={a.name}>
      <SwitchSetting
        id={`account-on-${a.id}`}
        label="Account on"
        help={main ? "This machine's own Claude sign-in." : a.reference}
        checked={a.enabled}
        onSave={(enabled) => update.mutateAsync({ id: a.id, enabled })}
        undoable
      />
      {several && (
        <SwitchSetting
          id={`account-spill-${a.id}`}
          label="Allow session moves"
          help="Its sessions can move away when it's full, and others can move to it."
          checked={a.spill}
          onSave={(spill) => update.mutateAsync({ id: a.id, spill })}
          undoable
        />
      )}
      <SettingBlock id={`account-use-${a.id}`}>
        <p className="text-muted-foreground text-xs break-words">
          {used ? `Used by ${used}.` : "No workspace uses it."}
        </p>
        {!main && editing && (
          <AccountForm account={a} onDone={() => setEditing(false)} />
        )}
        {!main && !editing && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              className={BUTTON}
              disabled={check.isPending || !a.enabled}
              onClick={() => check.mutate(a.id)}
            >
              {check.isPending ? "Checking…" : "Check token"}
            </Button>
            <Button
              variant="secondary"
              className={BUTTON}
              onClick={() => setEditing(true)}
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              className={`${BUTTON} text-destructive`}
              disabled={remove.isPending}
              onClick={() => remove.mutate(a.id)}
            >
              Remove
            </Button>
            {check.data?.ok && (
              <span className="text-xs" role="status">
                Token read.
              </span>
            )}
          </div>
        )}
        {problem && (
          <p className="text-destructive text-xs" role="alert">
            {problem}
          </p>
        )}
      </SettingBlock>
    </SettingSection>
  );
}

const KINDS = {
  tokenvault: { label: "tokenvault", a: "project", b: "desc" },
  keychain: { label: "macOS Keychain", a: "service", b: "account" },
} as const;
type Kind = keyof typeof KINDS;

const FIELD_LABELS = {
  project: "Tokenvault project",
  desc: "Tokenvault description",
  service: "Keychain service",
  account: "Keychain account (optional)",
};

function AccountForm({
  account,
  onDone,
}: {
  account?: AccountView;
  onDone: () => void;
}) {
  const { create, update } = useAccountMutations();
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<Kind>(account?.kind ?? "tokenvault");
  const [values, setValues] = useState({
    project: account?.project ?? "",
    desc: account?.desc ?? "",
    service: account?.service ?? "",
    account: account?.account ?? "",
  });
  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  const keys = [KINDS[kind].a, KINDS[kind].b];
  const fields = [
    { key: "name", label: "Name", value: name, set: setName, required: true },
    ...keys.map((key) => ({
      key,
      label: FIELD_LABELS[key],
      value: values[key],
      set: (v: string) => setValues((all) => ({ ...all, [key]: v })),
      required: key !== "account",
    })),
  ];
  return (
    <form
      data-setting={`account-form-${account?.id ?? "new"}`}
      className="space-y-3 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const chosen = Object.fromEntries(
          keys
            .filter((key) => values[key].trim())
            .map((key) => [key, values[key]])
        );
        const fields = { name, kind, ...chosen };
        if (account)
          update.mutate({ id: account.id, ...fields }, { onSuccess: onDone });
        else create.mutate(fields, { onSuccess: onDone });
      }}
    >
      <label className="block space-y-1 text-sm">
        <span>Token kept in</span>
        <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
          <SelectTrigger className={`${FIELD} w-full`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(KINDS).map(([value, k]) => (
              <SelectItem key={value} value={value}>
                {k.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {fields.map((f) => (
        <label key={f.key} className="block space-y-1 text-sm">
          <span>{f.label}</span>
          <Input
            className={FIELD}
            value={f.value}
            onChange={(e) => f.set(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            required={f.required}
          />
        </label>
      ))}
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" className={BUTTON} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className={BUTTON}
          onClick={onDone}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
