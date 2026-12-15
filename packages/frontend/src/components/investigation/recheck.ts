// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { isRunStateLive } from "@prismalens/contracts";
import {
	defaultAccessOf,
	useAgentChoice,
} from "@/components/agent/AgentPicker";
import { useIncidentRecord } from "@/components/incidents/record-context";
import { runNumber } from "@/components/incidents/run-facts";
import { recheckBrief } from "@/lib/run-verb";
import { runFollowUpLevel } from "./follow-up-level";

export { runFollowUpLevel };

/** Investigate again from a reported run: a new run with its report quoted; null when there is none. */
export function useRecheck():
	| ((
			text?: string,
			attachments?: string[],
			acceptRating?: boolean,
	  ) => Promise<void>)
	| null {
	const record = useIncidentRecord();
	const choice = useAgentChoice();
	const inv = record.run.investigation;
	const live = !!record.run.state && isRunStateLive(record.run.state);
	const harness = choice.harnesses.find((h) => h.id === inv?.harness);
	const report = inv?.report;
	// startOrGet hands back the live run and drops the recheck text, so offer none while any run is live.
	if (
		!inv ||
		!report ||
		live ||
		record.liveRun ||
		choice.isLoading ||
		inv.kind === "chat"
	)
		return null;
	const level = runFollowUpLevel(
		inv,
		defaultAccessOf(harness, choice.axes).level.level,
		live,
	);
	return (text = "", attachments = [], acceptRating) =>
		record.investigate({
			...(acceptRating ? { acceptRating: true } : {}),
			text: recheckBrief(report, runNumber(record.runs, inv.id), text),
			accessLevel: level,
			attachments,
		});
}
