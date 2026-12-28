// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use client";

/**
 * Settings hooks using oRPC client
 *
 * Type-safe hooks for settings operations using oRPC with TanStack Query.
 */
import {
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useHost } from "@/lib/host/session";
import type { OwnError } from "@/lib/save-errors";
import { orpc } from "../orpc-client";

// =============================================================================
// HARNESS STATUS
// =============================================================================

/**
 * Query key factory for harness auth status
 */
export const harnessKeys = {
	status: () => orpc.settings.harnesses.getHarnesses.key(),
	settings: () => orpc.settings.harnesses.getSettings.key(),
};

export function useHarnesses(enabled = true) {
	const { orpc } = useHost();
	return useQuery({
		enabled,
		...orpc.settings.harnesses.getHarnesses.queryOptions({
			input: {},
		}),
		// Several observers share this query (the settings card, the agent
		// picker it renders once loaded, the frame's readiness line). With no
		// data, a failed query flips back to pending on every refetch, and a
		// mount after the error would start one: the card spins, mounts the
		// picker, which refetches, which spins the card again, forever. The
		// error stays until "Try again" or the settings page's own invalidate.
		retryOnMount: false,
		refetchInterval: (query) =>
			query.state.data?.harnesses.some((h) => h.checking) ||
			query.state.data?.instances?.some((i) => i.checking)
				? 2000
				: false,
	});
}

/**
 * Fetch the persisted harness choice and model (`GET /settings/harness`).
 * `PRISMALENS_HARNESS`, when set, overrides this — `useHarnesses`' `selection`
 * carries that verdict, never this hook.
 */
export function useHarnessSettings() {
	const { orpc } = useHost();
	return useQuery(
		orpc.settings.harnesses.getSettings.queryOptions({
			input: {},
		}),
	);
}

/**
 * Persist the harness choice and/or model (`PATCH /settings/harness`).
 * Invalidates both the settings echo and the selection verdict — a saved
 * harness changes whether a thread would start right now.
 */
export function useUpdateHarnessSettings(ownError?: OwnError) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.settings.harnesses.updateSettings.mutationOptions({
			meta: { ownError },
		}),
		// The save answers the saved settings: cached first, so a next list builds on them even
		// when the read-back fails; pending until that read-back settles (#1180).
		onSuccess: async (saved) => {
			queryClient.setQueryData(
				orpc.settings.harnesses.getSettings.queryKey({ input: {} }),
				saved,
			);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: harnessKeys.settings() }),
				queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
			]);
		},
	});
}

export function useRestoreLocalAgent() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.settings.harnesses.restoreLocalAgent.mutationOptions(),
		onSuccess: () =>
			Promise.all([
				queryClient.invalidateQueries({ queryKey: harnessKeys.settings() }),
				queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
			]),
	});
}

/**
 * On-demand ACP handshake against one harness (`POST /settings/harness/check`,
 * #630). PATH presence (`useHarnesses`) says a binary exists, not that it is
 * logged in — this is the same probe `pl doctor` runs, spent only when the
 * operator asks for it, never on page load.
 */
export function useCheckHarness(id?: string, ownError?: OwnError) {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	const pending = useIsMutating({
		mutationKey: orpc.settings.harnesses.checkHarness.mutationKey(),
		predicate: (mutation) => {
			const input = mutation.state.variables as
				| { id?: string; agentInstance?: string | null }
				| undefined;
			return !!id && input?.id === id && !input.agentInstance;
		},
	});
	const check = useMutation({
		...orpc.settings.harnesses.checkHarness.mutationOptions(),
		// A check reads the agent; it saves nothing, so Settings shows no Saved (#1171).
		meta: { notASave: true, ownError },
		// A harness that answered may have offered its own model list (#639).
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
	});
	return id ? { ...check, isPending: pending > 0 } : check;
}

/** A new isolated instance of an agent, with its own home and sign-in (#1398). */
export function useCreateAgentInstance() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.settings.harnesses.createInstance.mutationOptions({
			meta: { ownError: "The Add login dialog shows it" },
		}),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
	});
}

/** Remove an added login (`POST /agents/instances/remove`): its row, sign-in and history. */
export function useRemoveAgentInstance() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.agents.instances.remove.mutationOptions({
			meta: { ownError: "The Remove dialog shows it" },
		}),
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
	});
}

/** Check all (`POST /settings/harness/check-all`, #1180): every installed agent whose check runs isolated, in turn. */
export function useCheckAllHarnesses() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.settings.harnesses.checkAllHarnesses.mutationOptions(),
		meta: { notASave: true },
		onSuccess: () =>
			queryClient.invalidateQueries({ queryKey: harnessKeys.status() }),
	});
}

export interface ThreadReadiness {
	/** Would a thread start right now? */
	isReady: boolean;
	/** Why it would not, worded by the server's gate. Undefined when ready. */
	blockedReason: string | undefined;
	isLoading: boolean;
}

/**
 * The ONE client-side answer to "can a thread run, and if not why" —
 * the server's gate verdict for the current selection, never re-derived here.
 * Deriving it from `activeProvider` or `harnesses.some(runnable)` is #521.
 */
export function useThreadReadiness(): ThreadReadiness {
	const { data, isLoading, isError } = useHarnesses();
	const selection = data?.selection;

	if (selection?.runnable) {
		return { isReady: true, blockedReason: undefined, isLoading: false };
	}

	const fallback = isLoading
		? "Checking whether a coding agent is usable…"
		: isError
			? "Could not check agent status — retry from Settings → Agent."
			: "No coding agent is available — see Settings → Agent.";

	return {
		isReady: false,
		blockedReason: selection?.blockedReason ?? fallback,
		isLoading,
	};
}

// =============================================================================
// DANGER ZONE
// =============================================================================

/**
 * Reset all data (threads and their runs)
 */
export function useResetData() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();

	return useMutation({
		...orpc.settings.danger.resetData.mutationOptions({
			meta: { ownError: "The Reset dialog shows it" },
		}),
		onSuccess: () => {
			// Invalidate all queries to refresh data
			queryClient.invalidateQueries();
		},
	});
}

/**
 * Factory reset - delete everything
 */
export function useFactoryReset() {
	const { orpc } = useHost();
	const queryClient = useQueryClient();
	return useMutation({
		...orpc.settings.danger.factoryReset.mutationOptions({
			meta: { ownError: "The Reset dialog shows it" },
		}),
		// The page stays open only then; otherwise the app loads afresh.
		onSuccess: (done) => {
			if (done.stillRunning) void queryClient.invalidateQueries();
		},
	});
}
