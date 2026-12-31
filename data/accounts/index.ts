import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LinkedAccounts } from "@/lib/accounts/linked";
import type { AccountsOverview } from "@/lib/accounts/types";
import { workspaceKeys } from "../workspaces";

export const accountKeys = {
  all: ["accounts"] as const,
};

async function json<T>(res: Response): Promise<T> {
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

const send = (url: string, method: string, body?: object) =>
  fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });

function useOverview<T>(select: (data: AccountsOverview) => T) {
  return useQuery({
    queryKey: accountKeys.all,
    queryFn: async () => json<AccountsOverview>(await fetch("/api/accounts")),
    staleTime: 30000,
    select,
  });
}

const allAccounts = (data: AccountsOverview) => data.accounts;
const spillState = ({ spill, events }: AccountsOverview) => ({ spill, events });

export const useLinkedAccountsQuery = () =>
  useQuery({
    queryKey: [...accountKeys.all, "linked"],
    queryFn: async () =>
      (
        await json<{ machines: LinkedAccounts[] }>(
          await fetch("/api/accounts/linked")
        )
      ).machines,
    staleTime: 30000,
    refetchInterval: 60000,
  });

export const useAccountsQuery = () => useOverview(allAccounts);
export const useAccountSpillQuery = () => useOverview(spillState);

export type AccountFields = {
  name?: string;
  kind?: "tokenvault" | "keychain";
  project?: string;
  desc?: string;
  service?: string;
  account?: string;
  enabled?: boolean;
  spill?: boolean;
};

export function useAccountMutations() {
  const client = useQueryClient();
  const onSuccess = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: accountKeys.all }),
      client.invalidateQueries({ queryKey: workspaceKeys.all }),
      client.invalidateQueries({ queryKey: ["usage"] }),
    ]);
  const create = useMutation({
    mutationFn: async (fields: AccountFields) =>
      json(await send("/api/accounts", "POST", fields)),
    onSuccess,
  });
  const update = useMutation({
    mutationFn: async ({ id, ...fields }: AccountFields & { id: string }) =>
      json(await send(`/api/accounts/${id}`, "PATCH", fields)),
    onSuccess,
  });
  const remove = useMutation({
    mutationFn: async (id: string) =>
      json(await send(`/api/accounts/${id}`, "DELETE")),
    onSuccess,
  });
  const check = useMutation({
    mutationFn: async (id: string) =>
      json<{ ok: boolean; error?: string }>(
        await send(`/api/accounts/${id}/check`, "POST")
      ),
  });
  const setSpill = useMutation({
    mutationFn: async (spill: boolean) =>
      json(await send("/api/accounts", "PATCH", { spill })),
    onSuccess,
  });
  return { create, update, remove, check, setSpill };
}
