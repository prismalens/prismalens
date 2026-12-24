// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import * as clock from "../../core/clock.js";

/** A sub-agent's work as its thread stored it. */
export interface SubagentWork {
	parent: { id: string; title: string | null };
	agent: { task: string; state: string };
	events: readonly CanonicalEvent[];
	/** What it returned to the agent that started it; null when none was captured. */
	result: string | null;
	/** Some of its text or steps were not kept. */
	cut: boolean;
	/** Where it worked; null when that is unknown. */
	folder: string | null;
}

/** Its task, steps and result as a thread's own conversation. Its asks stay behind: they are answered where they were raised. */
export function subagentRecord(work: SubagentWork): CanonicalEvent[] {
	const { parent, agent, result } = work;
	const steps = work.events.flatMap((e): CanonicalEvent[] => {
		if (e.kind === "tool_result") return [{ ...e, path: [] }];
		if (e.kind !== "agent_step") return [];
		// Its message id names a point in a session the new thread does not have.
		const { acpMessageId: _gone, ...step } = e;
		return [{ ...step, path: [] }];
	});
	const base = (ts: string | undefined) => ({
		runId: parent.id,
		branchId: "run",
		path: [],
		seq: 0,
		label: null,
		ts: ts ?? clock.date().toISOString(),
	});
	const lastSaid = steps
		.flatMap((e) =>
			e.kind === "agent_step" && e.text.trim() ? [e.text.trim()] : [],
		)
		.at(-1);
	const returned = result?.trim();
	// A long result is stored cut, ending in "…".
	const repeated =
		lastSaid === returned ||
		(!!returned?.endsWith("…") &&
			!!lastSaid?.startsWith(returned.slice(0, -1).trimEnd()));
	return [
		...(agent.task.trim()
			? [
					{
						kind: "operator_message" as const,
						...base(steps[0]?.ts),
						text: agent.task,
						mode: "queue" as const,
						delivered: true,
						origin: {
							kind: "thread" as const,
							id: parent.id,
							...(parent.title ? { name: parent.title.slice(0, 200) } : {}),
							link: threadPath(parent.id),
						},
					},
				]
			: []),
		...steps,
		// Most agents return their last words; those are not said twice.
		...(returned && !repeated
			? [
					{
						kind: "agent_step" as const,
						...base(steps.at(-1)?.ts),
						text: returned,
						toolCalls: [],
					},
				]
			: []),
	];
}

/** What the record alone does not tell the agent that takes it over. */
export function subagentNote(work: SubagentWork): string {
	const { agent, events, result, folder } = work;
	return [
		"This thread continues the work of a sub-agent another agent started. That agent's thread is unchanged.",
		folder
			? `The sub-agent worked in ${folder}. This thread may work in another folder, so check for its changes there.`
			: "The folder it worked in was not captured.",
		...(agent.task.trim() ? [] : ["Its task was not captured."]),
		...(events.length ? [] : ["Its steps were not captured."]),
		...(result?.trim() ? [] : ["Its result was not captured."]),
		...(agent.state === "running"
			? [
					"It was still running when this thread was opened, so later work is missing.",
				]
			: []),
		...(work.cut
			? ["Its record was cut: some of its text or steps are missing."]
			: []),
	].join("\n");
}
