// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstallJob } from "@prismalens/wire";
import type { HarnessId } from "@prismalens/wire/config/harness";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { agentFacts } from "@/lib/agent-facts";
import { useHost } from "@/lib/host/session";
import { harnessKeys, useHarnessSettings } from "./use-settings-orpc";

export function useManagedJobs() {
	const { orpc } = useHost();
	const host = useHarnessSettings().data?.canEditRuntime;
	const client = useQueryClient();
	const status = useQuery({
		...orpc.agents.managed.status.queryOptions({ input: {} }),
		enabled: !!host,
		retry: false,
		staleTime: 0,
		refetchInterval: (q) =>
			q.state.data?.jobs.some((j) => !j.outcome) ? 1000 : false,
	});
	const jobs = host ? status.data?.jobs : undefined;
	const completed = jobs
		?.filter((j) => j.outcome)
		.map((j) => j.id)
		.join();
	useEffect(() => {
		if (completed) {
			void client.invalidateQueries({ queryKey: harnessKeys.status() });
			void client.invalidateQueries({ queryKey: harnessKeys.settings() });
		}
	}, [client, completed]);
	return jobs ?? [];
}

/** Keeps Cancel and polling available if the first status request fails (#1557). */
function useSeedJob() {
	const { orpc } = useHost();
	const client = useQueryClient();
	return (
		operation: Pick<
			AgentInstallJob,
			"agent" | "id" | "version" | "target" | "pair"
		>,
	) =>
		client.setQueryData(
			orpc.agents.managed.status.queryKey({ input: {} }),
			(previous) => ({
				offer: null,
				jobs: [
					...(previous?.jobs ?? []).filter((j) => j.agent !== operation.agent),
					{ ...operation, phase: "downloading" as const },
				],
			}),
		);
}

export function useManagedInstall(
	agent: HarnessId | null,
	enabled: boolean,
	reinstall = false,
) {
	const { orpc } = useHost();
	const client = useQueryClient();
	const api = orpc.agents.managed;
	const seed = useSeedJob();
	// Only updates name a target; a finished one says nothing about installing the agent.
	const job = useManagedJobs().find(
		(j) => j.agent === agent && (!j.target || !j.outcome),
	);
	const managed = agentFacts(agent)?.managed;
	const offer = useQuery({
		...api.status.queryOptions({ input: { agent: agent ?? undefined } }),
		enabled:
			enabled &&
			!!managed &&
			!managed.deferInstall &&
			(!job ||
				(!!job.outcome && (reinstall || job.outcome.result !== "installed"))),
		retry: false,
		staleTime: 60000,
	});
	const jobsKey = api.status.queryKey({ input: {} });
	const refresh = () =>
		client.invalidateQueries({ queryKey: jobsKey, exact: true });
	const install = useMutation({
		...api.install.mutationOptions({
			meta: { ownError: "The line under the install" },
		}),
		onSuccess: seed,
		onError: () => void offer.refetch(),
		onSettled: refresh,
	});
	const cancel = useMutation({
		...api.cancel.mutationOptions({
			meta: { ownError: "The line under the install" },
		}),
		onSettled: refresh,
	});
	const version = offer.data?.offer?.version;
	return {
		job,
		offer: enabled ? offer.data?.offer : null,
		pending: install.isPending || cancel.isPending,
		checkingOffer: offer.isLoading,
		error:
			(install.variables?.agent === agent ? install.error : null) ??
			(cancel.variables?.agent === agent ? cancel.error : null) ??
			offer.error,
		cancelError: cancel.variables?.agent === agent ? cancel.error : null,
		checkAgain: () => void offer.refetch(),
		start: () => {
			if (agent && version) install.mutate({ agent, version });
		},
		cancel: () => {
			if (agent && job) cancel.mutate({ agent, id: job.id });
		},
	};
}

/** What each installed copy can update or roll back to. Host only. */
export function useAgentUpdates() {
	const { orpc } = useHost();
	const client = useQueryClient();
	const host = useHarnessSettings().data?.canEditRuntime;
	const api = orpc.agents.updates;
	const completed = useManagedJobs()
		.map((job) => job.outcome?.id ?? "")
		.join("");
	const list = useQuery({
		...api.list.queryOptions(),
		enabled: !!host,
		retry: false,
		staleTime: 0,
	});
	useEffect(() => {
		if (completed) void client.invalidateQueries({ queryKey: api.key() });
	}, [api, client, completed]);
	return list;
}

export function useAgentProgram(agent: HarnessId) {
	const { orpc } = useHost();
	const client = useQueryClient();
	const api = orpc.agents.managed;
	const program = useQuery({
		...api.program.queryOptions({ input: { agent } }),
		retry: false,
		staleTime: 0,
	});
	const install = useManagedInstall(
		agent,
		!!program.data && !program.data.cli.active,
		true,
	);
	const seed = useSeedJob();
	const job = useManagedJobs().find((j) => j.agent === agent);
	const completed = job?.outcome?.id;
	useEffect(() => {
		if (completed)
			void client.invalidateQueries({
				queryKey: api.program.queryKey({ input: { agent } }),
			});
	}, [agent, api, client, completed]);
	const refresh = () =>
		Promise.all([
			client.invalidateQueries({
				queryKey: api.program.queryKey({ input: { agent } }),
			}),
			client.invalidateQueries({ queryKey: orpc.agents.updates.key() }),
			client.invalidateQueries({ queryKey: harnessKeys.status() }),
		]);
	const updates = useAgentUpdates();
	const apply = useMutation({
		...orpc.agents.updates.apply.mutationOptions({
			meta: { ownError: "The line under the installed copies" },
		}),
		onSuccess: seed,
		onSettled: () =>
			Promise.all([
				refresh(),
				client.invalidateQueries({ queryKey: api.status.key() }),
			]),
	});
	const rollback = useMutation({
		...api.rollback.mutationOptions({
			meta: { ownError: "The line under the installed copies" },
		}),
		onSettled: refresh,
	});
	const repair = useMutation({
		...api.repair.mutationOptions({
			meta: { ownError: "The line under the installed copies" },
		}),
		onSettled: refresh,
	});
	const remove = useMutation({
		...api.remove.mutationOptions({
			meta: { ownError: "The Remove dialog shows it" },
		}),
		onSuccess: () => client.invalidateQueries({ queryKey: api.status.key() }),
		onSettled: refresh,
	});
	return { program, updates, apply, rollback, repair, remove, install, job };
}
