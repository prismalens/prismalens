// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

/** What loads into each agent, and the one PrismaLens set beside its own (#1180 §3.1-§3.3). */
import type {
	AgentLoadoutInput,
	SharedMcpServerView,
	SharedSet,
	StartSignInInput,
} from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { desktopBridge } from "@/lib/desktop";
import type { OwnError } from "@/lib/save-errors";
import { orpc } from "../orpc-client";

export const agentSetupKeys = {
	all: () => orpc.settings.agentSetup.key(),
	sharedSet: () => orpc.settings.agentSetup.sharedSet.queryKey({ input: {} }),
};

/** One agent's loadout for a project and profile; fetched only while `enabled`, never polled. */
export function useAgentLoadout(input: AgentLoadoutInput, enabled: boolean) {
	return useQuery({
		...orpc.settings.agentSetup.loadout.queryOptions({ input }),
		enabled,
	});
}

export function useSharedSet(enabled = true) {
	return useQuery({
		...orpc.settings.agentSetup.sharedSet.queryOptions({ input: {} }),
		enabled,
	});
}

/** User-scope MCP servers in installed agents' own config a share can start from. */
export function useSharedSources(enabled = true) {
	return useQuery({
		...orpc.settings.agentSetup.sharedSources.queryOptions({ input: {} }),
		enabled,
	});
}

/**
 * Every set change answers with the whole set; a loadout may change with it. A set read already
 * under way is cancelled first, so its older list never lands over this one.
 */
function useSetChange() {
	const queryClient = useQueryClient();
	return async (set: SharedSet) => {
		const queryKey = agentSetupKeys.sharedSet();
		await queryClient.cancelQueries({ queryKey });
		queryClient.setQueryData(queryKey, set);
		void queryClient.invalidateQueries({ queryKey });
		void queryClient.invalidateQueries({
			queryKey: orpc.settings.agentSetup.loadout.key(),
		});
		void queryClient.invalidateQueries({
			queryKey: orpc.settings.toolServers.definition.key(),
		});
	};
}

/** What one server runs; mounted only while the person has it open, and dropped right after. */
export function useToolServerDefinition(name: string) {
	return useQuery({
		...orpc.settings.toolServers.definition.queryOptions({ input: { name } }),
		gcTime: 0,
	});
}

export function useUpdateSharedSet(ownError?: OwnError) {
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.updateSharedSet.mutationOptions({
			meta: { ownError },
		}),
		onSuccess: onSet,
	});
}

export function useApproveSharedServer() {
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.approveSharedServer.mutationOptions({
			meta: { ownError: "The dialog that shares or adds it shows it" },
		}),
		onSuccess: onSet,
	});
}

/** A call on one server answers with its changed row, which takes the old one's place. */
function useRowChange() {
	const queryClient = useQueryClient();
	return async (server: SharedMcpServerView) => {
		const queryKey = agentSetupKeys.sharedSet();
		await queryClient.cancelQueries({ queryKey });
		queryClient.setQueryData<SharedSet>(
			queryKey,
			(set) =>
				set && {
					...set,
					servers: set.servers.map((s) =>
						s.name === server.name ? server : s,
					),
				},
		);
		void queryClient.invalidateQueries({ queryKey });
		void queryClient.invalidateQueries({
			queryKey: orpc.settings.agentSetup.loadout.key(),
		});
	};
}

/** The agents one server goes to; the others keep theirs. */
export function useSetToolServerAgents() {
	const onRow = useRowChange();
	return useMutation({
		...orpc.settings.toolServers.setAgents.mutationOptions({
			meta: { ownError: "The server's page shows it" },
		}),
		onSuccess: onRow,
	});
}

const ACCESS_SHOWS_IT = "The server's Access part shows it";

/** Every change to how one server is signed in to, by call. */
export function useToolServerCalls() {
	const queryClient = useQueryClient();
	const onSuccess = useRowChange();
	// A refused call often means the row is out of date.
	const onError = () =>
		void queryClient.invalidateQueries({
			queryKey: agentSetupKeys.sharedSet(),
		});
	const c = orpc.settings.toolServers;
	const meta = { ownError: ACCESS_SHOWS_IT };
	return {
		saveKey: useMutation({
			...c.saveKey.mutationOptions({ meta }),
			onSuccess,
			onError,
		}),
		forgetKey: useMutation({
			...c.forgetKey.mutationOptions({ meta }),
			onSuccess,
			onError,
		}),
		saveClient: useMutation({
			...c.saveClient.mutationOptions({ meta }),
			onSuccess,
			onError,
		}),
		cancelSignIn: useMutation({
			...c.cancelSignIn.mutationOptions({ meta }),
			onSuccess,
			onError,
		}),
		signOut: useMutation({
			...c.signOut.mutationOptions({ meta }),
			onSuccess: ({ server }) => onSuccess(server),
			onError,
		}),
		answerNetwork: useMutation({
			...c.answerNetwork.mutationOptions({ meta }),
			onSuccess,
			onError,
		}),
	};
}

/**
 * Opens the service's page in a new tab. The tab is opened on the press, since a browser blocks
 * one opened after the answer; the desktop app hands the link to the person's own browser.
 */
export function useSignInToTool() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (input: StartSignInInput) => {
			const desktop = !!desktopBridge();
			const tab = desktop ? null : window.open("", "_blank");
			if (tab) tab.opener = null;
			try {
				const { url } = await orpc.settings.toolServers.startSignIn.call(input);
				if (tab) tab.location.replace(url);
				else if (desktop) window.open(url, "_blank", "noreferrer");
				else window.location.assign(url);
			} catch (e) {
				tab?.close();
				throw e;
			}
		},
		meta: { ownError: ACCESS_SHOWS_IT, notASave: true },
		onSettled: () =>
			void queryClient.invalidateQueries({
				queryKey: agentSetupKeys.sharedSet(),
			}),
	});
}

export function useRemoveSharedServer() {
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.removeSharedServer.mutationOptions({
			meta: { ownError: "The Remove dialog shows it" },
		}),
		onSuccess: onSet,
	});
}

/** `agent.useSharedSet`: one agent in or out of every server and the instructions. */
export function useSetSharedMembership() {
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.setSharedMembership.mutationOptions(),
		onSuccess: onSet,
	});
}

/** A source with every argument and the URL path masked; reads, saves nothing. */
export function usePreviewSharedServer() {
	return useMutation({
		...orpc.settings.agentSetup.previewSharedServer.mutationOptions({
			meta: { ownError: "The share dialog shows it", notASave: true },
		}),
	});
}

/** One argument or the URL path, when the person presses that row's Reveal. */
export function useRevealSharedServerRow() {
	return useMutation({
		...orpc.settings.agentSetup.revealSharedServerRow.mutationOptions({
			meta: { ownError: "The share dialog shows it", notASave: true },
		}),
	});
}
