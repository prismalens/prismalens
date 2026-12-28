// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Apps outside PrismaLens that a person connected, and the sign-ins that wait for an answer. */
import type {
	SignInView,
	ToolClient,
	ToolClientList,
} from "@prismalens/wire";
import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useOperator } from "@/hooks/use-operator";
import { useHost } from "@/lib/host/session";
import { usePreview } from "./use-previews-orpc";

type Address = "local" | "https";
type Host = ReturnType<typeof useHost>;
const SIGN_IN_POLL_MS = 2000;
/** These show their own result on the page, so the Saved mark stays out of it. */
const notASave = { notASave: true };

/** The owner's list, asked for only while the preview is on. The live topic `apps` keeps it fresh. */
export function useToolClients() {
	const { orpc } = useHost();
	const { managesPairing } = useOperator();
	const on = usePreview("connected-apps");
	return useQuery({
		...orpc.toolClients.manage.list.queryOptions({ input: {} }),
		enabled: managesPairing && on,
	});
}

/** How many sign-ins wait for the owner. */
export function useAppsWaiting(): number {
	const { data } = useToolClients();
	return data?.requests.filter((r) => r.state === "asking").length ?? 0;
}

/** Reads the list again once a change is in; a read already under way never lands over it. */
function useListChange() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return async (change?: (list: ToolClientList) => ToolClientList) => {
		const queryKey = orpc.toolClients.manage.list.queryKey({ input: {} });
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
	const { orpc } = useHost();
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.update.mutationOptions(),
		onSuccess: (client) => onChange(withClient(client)),
	});
}

export function useAllowToolClient() {
	const { orpc } = useHost();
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
	const { orpc } = useHost();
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
	const { orpc } = useHost();
	const onChange = useListChange();
	return useMutation({
		...orpc.toolClients.manage.disconnect.mutationOptions(),
		meta: notASave,
		onSuccess: ({ client }) => onChange(withClient(client)),
	});
}

/** Takes an app that is off out of the list, or brings it back. */
export function useSetToolClientRemoved() {
	const { orpc } = useHost();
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
	const { orpc } = useHost();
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
	const { orpc } = useHost();
	return useQuery(orpc.toolClients.manage.setup.queryOptions({ input }));
}

/** With the preview turned off the route is gone, so a request that was open has ended. */
async function readSignIn(
	client: Host["client"],
	address: Address,
	id: string,
): Promise<SignInView> {
	try {
		return await client.toolClients.signIn({ address, id });
	} catch (error) {
		if ((error as { code?: string }).code === "NOT_FOUND")
			return { view: "ended" };
		throw error;
	}
}

/** The page an app opened. It polls, since a browser that isn't paired has no live stream. */
export function useToolClientSignIn(address: Address, id: string) {
	const { client, orpc } = useHost();
	return useQuery({
		queryKey: orpc.toolClients.signIn.queryKey({ input: { address, id } }),
		queryFn: () => readSignIn(client, address, id),
		refetchInterval: ({ state }) =>
			state.data?.view === "connected" || state.data?.view === "ended"
				? false
				: SIGN_IN_POLL_MS,
		// The person may answer in another window while this one is behind it.
		refetchIntervalInBackground: true,
	});
}
