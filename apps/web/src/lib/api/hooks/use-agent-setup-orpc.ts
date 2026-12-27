// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

/** What loads into each agent, and the one PrismaLens set beside its own (#1180 §3.1-§3.3). */
import type { AgentLoadoutInput, SharedSet } from "@prismalens/wire";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import type { OwnError } from "@/lib/save-errors";
import { orpc } from "../orpc-client";

export const agentSetupKeys = {
	all: () => orpc.settings.agentSetup.key(),
	sharedSet: () => orpc.settings.agentSetup.sharedSet.queryKey({ input: {} }),
};

/** One agent's loadout for a project and profile; fetched only while `enabled`, never polled. */
export function useAgentLoadout(input: AgentLoadoutInput, enabled: boolean) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.settings.agentSetup.loadout.queryOptions({ input }),
		enabled,
	});
}

export function useSharedSet(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		...orpc.settings.agentSetup.sharedSet.queryOptions({ input: {} }),
		enabled,
	});
}

/** User-scope MCP servers in installed agents' own config a share can start from. */
export function useSharedSources(enabled = true) {
	const { orpc } = useHost();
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
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return async (set: SharedSet) => {
		const queryKey = agentSetupKeys.sharedSet();
		await queryClient.cancelQueries({ queryKey });
		queryClient.setQueryData(queryKey, set);
		void queryClient.invalidateQueries({ queryKey });
		void queryClient.invalidateQueries({
			queryKey: orpc.settings.agentSetup.loadout.key(),
		});
	};
}

export function useUpdateSharedSet(ownError?: OwnError) {
	const { orpc } = useHost();
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.updateSharedSet.mutationOptions({
			meta: { ownError },
		}),
		onSuccess: onSet,
	});
}

export function useApproveSharedServer() {
	const { orpc } = useHost();
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.approveSharedServer.mutationOptions({
			meta: { ownError: "The share dialog shows it" },
		}),
		onSuccess: onSet,
	});
}

export function useRemoveSharedServer() {
	const { orpc } = useHost();
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.removeSharedServer.mutationOptions(),
		onSuccess: onSet,
	});
}

export function useRestoreSharedServer() {
	const { orpc } = useHost();
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.restoreSharedServer.mutationOptions(),
		onSuccess: onSet,
	});
}

/** `agent.useSharedSet`: one agent in or out of every server and the instructions. */
export function useSetSharedMembership() {
	const { orpc } = useHost();
	const onSet = useSetChange();
	return useMutation({
		...orpc.settings.agentSetup.setSharedMembership.mutationOptions(),
		onSuccess: onSet,
	});
}

/** A source with every argument and the URL path masked; reads, saves nothing. */
export function usePreviewSharedServer() {
	const { orpc } = useHost();
	return useMutation({
		...orpc.settings.agentSetup.previewSharedServer.mutationOptions({
			meta: { ownError: "The share dialog shows it", notASave: true },
		}),
	});
}

/** One argument or the URL path, when the person presses that row's Reveal. */
export function useRevealSharedServerRow() {
	const { orpc } = useHost();
	return useMutation({
		...orpc.settings.agentSetup.revealSharedServerRow.mutationOptions({
			meta: { ownError: "The share dialog shows it", notASave: true },
		}),
	});
}
