import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AccountView } from "@/lib/accounts/types";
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

export function useAccountsQuery() {
  return useQuery({
    queryKey: accountKeys.all,
    queryFn: async () =>
      (await json<{ accounts: AccountView[] }>(await fetch("/api/accounts")))
        .accounts,
    staleTime: 30000,
  });
}

export type AccountFields = {
  name?: string;
  project?: string;
  desc?: string;
  enabled?: boolean;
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
  return { create, update, remove, check };
}
