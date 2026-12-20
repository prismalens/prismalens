// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import type { AgentInstallJob } from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { agentFacts } from "@/lib/agent-facts";
import { orpc } from "../orpc-client";
import { harnessKeys, useHarnessSettings } from "./use-settings-orpc";

export function useManagedJobs() {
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

export function useManagedInstall(
	agent: HarnessId | null,
	enabled: boolean,
	reinstall = false,
) {
	const client = useQueryClient();
	const api = orpc.agents.managed;
	const job = useManagedJobs().find(
		(j) => j.agent === agent && (j.target !== "adapter" || !j.outcome),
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
		...api.install.mutationOptions(),
		onSuccess: (operation) => {
			// Keep Cancel and polling available if the first status request fails (#1557).
			client.setQueryData(jobsKey, (previous) => ({
				offer: null,
				jobs: [
					...(previous?.jobs ?? []).filter((j) => j.agent !== operation.agent),
					{ ...operation, phase: "downloading" as const },
				],
			}));
		},
		onError: () => void offer.refetch(),
		onSettled: refresh,
	});
	const cancel = useMutation({
		...api.cancel.mutationOptions(),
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
		checkAgain: () => void offer.refetch(),
		start: () => {
			if (agent && version) install.mutate({ agent, version });
		},
		cancel: () => {
			if (agent && job) cancel.mutate({ agent, id: job.id });
		},
	};
}

/** Settings → About: what each installed copy can update or roll back to. Host only. */
export function useAgentUpdates(jobs: AgentInstallJob[]) {
	const client = useQueryClient();
	const host = useHarnessSettings().data?.canEditRuntime;
	const api = orpc.agents;
	const list = useQuery({
		...api.updates.list.queryOptions(),
		enabled: !!host,
		retry: false,
		staleTime: 0,
	});
	const completed = jobs.map((job) => job.outcome?.id ?? "").join();
	useEffect(() => {
		if (completed)
			void client.invalidateQueries({ queryKey: api.updates.key() });
	}, [api, client, completed]);
	const refresh = () =>
		Promise.all([
			client.invalidateQueries({ queryKey: api.key() }),
			client.invalidateQueries({ queryKey: harnessKeys.status() }),
		]);
	const apply = useMutation({
		...api.updates.apply.mutationOptions(),
		onSettled: refresh,
	});
	const cancel = useMutation({
		...api.managed.cancel.mutationOptions(),
		onSettled: refresh,
	});
	const rollback = useMutation({
		...api.managed.rollback.mutationOptions(),
		onSettled: refresh,
	});
	return { list, apply, cancel, rollback };
}

export function useAgentProgram(agent: HarnessId) {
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
	const completed = install.job?.outcome?.id;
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
			client.invalidateQueries({ queryKey: harnessKeys.status() }),
		]);
	const rollback = useMutation({
		...api.rollback.mutationOptions(),
		onSettled: refresh,
	});
	const repair = useMutation({
		...api.repair.mutationOptions(),
		onSettled: refresh,
	});
	const remove = useMutation({
		...api.remove.mutationOptions(),
		onSuccess: () => client.invalidateQueries({ queryKey: api.status.key() }),
		onSettled: refresh,
	});
	return { program, rollback, repair, remove, install };
}
