"use client";

import { useState } from "react";
import { SettingBlock, SettingSection } from "@/components/Settings/SettingRow";
import { SwitchSetting } from "@/components/Settings/settings-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { useAccountMutations, useAccountsQuery } from "@/data/accounts";
import { MAIN_ACCOUNT, type AccountView } from "@/lib/accounts/types";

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
        A workspace runs its Claude agents on one account, chosen under
        Workspaces. Turning an account off stops new starts in its workspaces;
        nothing moves to another account.
      </p>
      {accounts.map((a) => (
        <AccountCard key={a.id} account={a} />
      ))}
      {adding ? (
        <SettingSection
          title="Add an account"
          help="AgentOS stores where the token is kept in tokenvault, never the token itself. Make one with `claude setup-token`, signed in as that account."
        >
          <AccountForm onDone={() => setAdding(false)} />
        </SettingSection>
      ) : (
        <Button className={BUTTON} onClick={() => setAdding(true)}>
          Add an account
        </Button>
      )}
    </div>
  );
}

function AccountCard({ account: a }: { account: AccountView }) {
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
        label={main ? "Sign-in" : "Token"}
        help={main ? "This machine's own Claude sign-in." : a.reference}
        checked={a.enabled}
        onSave={(enabled) => update.mutateAsync({ id: a.id, enabled })}
        undoable
      />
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

function AccountForm({
  account,
  onDone,
}: {
  account?: AccountView;
  onDone: () => void;
}) {
  const { create, update } = useAccountMutations();
  const [name, setName] = useState(account?.name ?? "");
  const [project, setProject] = useState(account?.project ?? "");
  const [desc, setDesc] = useState(account?.desc ?? "");
  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error;
  const fields = [
    { label: "Name", value: name, set: setName },
    { label: "Tokenvault project", value: project, set: setProject },
    { label: "Tokenvault description", value: desc, set: setDesc },
  ];
  return (
    <form
      data-setting={`account-form-${account?.id ?? "new"}`}
      className="space-y-3 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const values = { name, project, desc };
        if (account)
          update.mutate({ id: account.id, ...values }, { onSuccess: onDone });
        else create.mutate(values, { onSuccess: onDone });
      }}
    >
      {fields.map((f) => (
        <label key={f.label} className="block space-y-1 text-sm">
          <span>{f.label}</span>
          <Input
            className={FIELD}
            value={f.value}
            onChange={(e) => f.set(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            required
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
