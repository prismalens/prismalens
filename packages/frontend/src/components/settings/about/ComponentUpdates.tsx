// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstallJob, AgentUpdateRow } from "@prismalens/contracts";
import { ActionButton } from "@/components/kit/ActionButton";
import { SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { agentFacts } from "@/lib/agent-facts";
import {
	useAgentUpdates,
	useManagedJobs,
} from "@/lib/api/hooks/use-managed-agents";
import { copyName, installText } from "../install-text";

const labelOf = (agent: string) => agentFacts(agent)?.label ?? agent;
const isFor = (row: AgentUpdateRow, job: AgentInstallJob) =>
	row.agent === job.agent && row.target === (job.target ?? "cli");

/** About → Updates: each agent copy PrismaLens installed, with its update and its way back. */
export function ComponentUpdates() {
	const jobs = useManagedJobs();
	const updates = useAgentUpdates(jobs);
	const rows = updates.list.data?.rows ?? [];
	return (
		<>
			{rows.map((row) => (
				<UpdateRow
					key={`${row.agent}-${row.target}`}
					row={row}
					job={jobs.find((job) => isFor(row, job))}
					busy={jobs.some((job) => job.agent === row.agent && !job.outcome)}
					updates={updates}
				/>
			))}
			{jobs
				.filter((job) => !rows.some((row) => isFor(row, job)))
				.map((job) => (
					<SettingRow
						key={job.id}
						label={labelOf(job.agent)}
						description={
							<span role="status" data-testid="agent-install-status">
								{installText(job)}
							</span>
						}
					/>
				))}
			{updates.list.isError && (
				<SettingRow
					label="Agents"
					description={<span role="alert">Couldn't check agent updates.</span>}
				>
					<Button
						variant="secondary"
						size="sm"
						disabled={updates.list.isFetching}
						onClick={() => void updates.list.refetch()}
					>
						Retry
					</Button>
				</SettingRow>
			)}
		</>
	);
}

function UpdateRow({
	row,
	job,
	busy,
	updates: { apply, cancel, rollback },
}: {
	row: AgentUpdateRow;
	job?: AgentInstallJob;
	busy: boolean;
	updates: ReturnType<typeof useAgentUpdates>;
}) {
	const { agent, target, active, update, needsApp, rollback: back } = row;
	const label = labelOf(agent);
	const own = { agent, target };
	const live = job && !job.outcome ? job : null;
	const failed =
		job?.outcome?.result === "failed" &&
		job.version === update?.version &&
		!needsApp;
	const isOwn = (input?: { agent: string; target?: string }) =>
		input?.agent === agent && (input.target ?? "cli") === target;
	const error =
		(isOwn(apply.variables) ? apply.error : null) ??
		(isOwn(rollback.variables) ? rollback.error : null) ??
		(cancel.variables?.agent === agent ? cancel.error : null);
	const ctx = (save: () => Promise<unknown>) => ({
		facts: {},
		program: { agent, save },
	});
	const name = copyName(label, { target, version: active, ...update });
	function status() {
		if (job && (live || failed)) return installText(job);
		if (needsApp)
			return `${copyName(label, { target, version: needsApp })} needs a newer PrismaLens. Update PrismaLens first.`;
		if (update) return `You have ${active}`;
		return `Updated from ${back?.previous}`;
	}
	const backName = back
		? `${back.previous}${
				back.pair
					? ` with ${target === "cli" ? "adapter" : label} ${back.pair.previous}`
					: ""
			}`
		: "";
	return (
		<SettingRow
			testId={`agent-update-${agent}-${target}`}
			label={<span className="wrap-anywhere">{name}</span>}
			description={
				<span
					role="status"
					className="whitespace-normal wrap-anywhere"
					data-testid="agent-install-status"
				>
					{status()}
				</span>
			}
			below={
				(update?.note || error) && (
					<>
						{update?.note && (
							<p className="text-body text-text-2 wrap-anywhere">
								{name} has limited support in PrismaLens:{" "}
								{update.note.trim().replace(/\.$/, "")}.
							</p>
						)}
						{error && (
							<p role="alert" className="text-body text-danger wrap-anywhere">
								{error.message}
							</p>
						)}
					</>
				)
			}
		>
			{live ? (
				<Button
					size="sm"
					variant="secondary"
					aria-label={`Cancel ${label} update`}
					disabled={cancel.isPending || live.phase === "cancelling"}
					onClick={() => cancel.mutate({ agent, id: live.id })}
				>
					Cancel
				</Button>
			) : (
				<>
					{back && (
						<ActionButton
							action="app.agentProgram"
							size="sm"
							variant="secondary"
							aria-label={`Roll back to ${backName}, ${label}`}
							disabled={busy}
							ctx={ctx(() => rollback.mutateAsync({ ...own, expected: back }))}
						>
							Roll back to {backName}
						</ActionButton>
					)}
					{update && (
						<ActionButton
							action="app.agentProgram"
							size="sm"
							variant="secondary"
							aria-label={`${failed ? "Retry" : "Update"} ${name}`}
							disabled={busy}
							ctx={ctx(() =>
								apply.mutateAsync({
									...own,
									version: update.version,
									pair: update.pair,
								}),
							)}
						>
							{failed ? "Retry" : "Update"}
						</ActionButton>
					)}
				</>
			)}
		</SettingRow>
	);
}
