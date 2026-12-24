// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

/** Apps outside PrismaLens that a person connected, and the sign-ins that wait for an answer. */
import type { ToolClient, ToolClientList } from "@prismalens/contracts";
import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useOperator } from "@/hooks/use-operator";
import { orpc } from "../orpc-client";

type Address = "local" | "https";
const SIGN_IN_POLL_MS = 2000;
/** These show their own result on the page, so the Saved mark stays out of it. */
const notASave = { notASave: true };

const listKey = () => orpc.toolClients.manage.list.queryKey({ input: {} });

/** The owner's list; any other device never asks. The live topic `apps` keeps it fresh. */
export function useToolClients() {
	const { managesPairing } = useOperator();
	return useQuery({
		...orpc.toolClients.manage.list.queryOptions({ input: {} }),
		enabled: managesPairing,
	});
}

/** Whether Connected apps is drawn at all here, and how many sign-ins wait. */
export function useAppsDoor(): { shown: boolean; waiting: number } {
	const { data } = useToolClients();
	return {
		shown: data?.enabled ?? false,
		waiting: data?.requests.filter((r) => r.state === "asking").length ?? 0,
	};
}

/** Reads the list again once a change is in; a read already under way never lands over it. */
function useListChange() {
	const queryClient = useQueryClient();
	return async (change?: (list: ToolClientList) => ToolClientList) => {
		const queryKey = listKey();
		await queryClient.cancelQueries({ queryKey });
		if (change)
			queryClient.setQueryData<ToolClientList>(
				queryKey,
				(list) => list && change(list),
			);
		void queryClient.invalidateQueries({ queryKey: orpc.toolClients.key() });
	};
}

const withClient = (client: ToolClient) => (list: ToolClientList) => ({
	...list,
	clients: list.clients.map((c) => (c.id === client.id ? client : c)),
});

export function useUpdateToolClient() {
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.update.mutationOptions(),
		onSuccess: (client) => onChange(withClient(client)),
	});
}

export function useAllowToolClient() {
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.allow.mutationOptions(),
		meta: notASave,
		onSuccess: (request) =>
			onChange((list) => ({
				...list,
				requests: list.requests.map((r) => (r.id === request.id ? request : r)),
			})),
	});
}

export function useRefuseToolClient() {
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.refuse.mutationOptions(),
		meta: notASave,
		onSuccess: (_, { id }) =>
			onChange((list) => ({
				...list,
				requests: list.requests.filter((r) => r.id !== id),
			})),
	});
}

export function useDisconnectToolClient() {
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.disconnect.mutationOptions(),
		meta: notASave,
		onSuccess: ({ client }) => onChange(withClient(client)),
	});
}

/** Takes an app that is off out of the list, or brings it back. */
export function useSetToolClientRemoved() {
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.setRemoved.mutationOptions(),
		meta: notASave,
		onSuccess: (_, { id, removed }) =>
			onChange(
				removed
					? (list) => ({
							...list,
							clients: list.clients.filter((c) => c.id !== id),
						})
					: undefined,
			),
	});
}

export function useToolClientActivity(id: string) {
	return useInfiniteQuery(
		orpc.toolClients.manage.activity.infiniteOptions({
			input: (cursor: string | undefined) => ({ id, cursor }),
			initialPageParam: undefined as string | undefined,
			getNextPageParam: (last) => last.next ?? undefined,
		}),
	);
}

export function useToolClientSetup(input: {
	kind: ToolClient["kind"];
	address: Address;
}) {
	return useQuery(orpc.toolClients.manage.setup.queryOptions({ input }));
}

/** The page an app opened. It polls, since a browser that isn't paired has no live stream. */
export function useToolClientSignIn(address: Address, id: string) {
	return useQuery({
		...orpc.toolClients.signIn.queryOptions({ input: { address, id } }),
		refetchInterval: ({ state }) =>
			state.data?.view === "connected" || state.data?.view === "ended"
				? false
				: SIGN_IN_POLL_MS,
		// The person may answer in another window while this one is behind it.
		refetchIntervalInBackground: true,
	});
}
