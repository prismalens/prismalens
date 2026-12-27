// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSummary } from "@prismalens/contracts";
import { AgentMark } from "@/components/agent/AgentMark";
import { Status, type StatusKind, statusWord } from "@/components/kit/Status";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { Arrive, Swap } from "@/components/shared/Stay";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { agentFacts } from "@/lib/agent-facts";
import { useAgentRequest } from "../send-turn";
import { BoxMore, BoxRow } from "./BoxRow";
import { worstSubagent } from "./box-readings";

const STATUS: Record<SubagentSummary["state"], StatusKind> = {
	running: "working",
	failed: "failed",
	completed: "done",
	cancelled: "stopped",
};

function StateMark({ state }: { state: SubagentSummary["state"] }) {
	return (
		<Swap is={state} pop={state !== "running"}>
			<Status kind={STATUS[state]} showWord={false} fact={null} />
		</Swap>
	);
}

/** The most lines the sub-agents may take, "N more" included. */
const MOST = 7;
const MOST_PHONE = 5;

/** The current message's sub-agents, oldest first, so each keeps the line it started on. */
export function SubagentRows({
	subagents,
	agent,
	onOpen,
	onOpenAll,
}: {
	subagents: readonly SubagentSummary[];
	/** The thread's agent; agents say no more of a sub-agent, so nothing else is claimed. */
	agent: string;
	onOpen: (sessionId: string) => void;
	onOpenAll: () => void;
}) {
	const most = useMediaQuery(PHONE) ? MOST_PHONE : MOST;
	const shown =
		subagents.length > most ? subagents.slice(0, most - 1) : subagents;
	const hidden = subagents.slice(shown.length);
	const worst = worstSubagent(hidden);
	return (
		<>
			{shown.map((s) => (
				<SubagentRow
					key={s.sessionId}
					sub={s}
					agent={agent}
					onOpen={() => onOpen(s.sessionId)}
				/>
			))}
			{hidden.length > 0 && (
				<BoxMore
					id="subagents-more"
					count={hidden.length}
					what="sub-agents"
					mark={worst && <StateMark state={worst} />}
					onOpen={onOpenAll}
				/>
			)}
		</>
	);
}

function SubagentRow({
	sub: s,
	agent,
	onOpen,
}: {
	sub: SubagentSummary;
	agent: string;
	onOpen: () => void;
}) {
	const ask = useAgentRequest();
	const word = statusWord(STATUS[s.state]);
	const name = agentFacts(agent)?.label ?? agent;
	return (
		<Surface
			id="subagent.node"
			ctx={{
				title: s.title,
				target: s.sessionId,
				onOpen,
				onRetry: () =>
					void ask(
						`The sub-agent "${s.title}" failed. Find out why and try it again.`,
					),
				facts: { is: { openable: true, retryable: s.state === "failed" } },
			}}
		>
			<Arrive data-subagent={s.state}>
				<BoxRow
					id="subagent"
					part="subagent"
					is={s.state}
					mark={<AgentMark id={agent} size="row" />}
					quiet={s.state === "completed" || s.state === "cancelled"}
					label={
						<span className="flex min-w-0" dir="auto">
							<Text overflow="truncate" told>
								{s.title}
							</Text>
						</span>
					}
					hint={s.title}
					meta={`${name}, ${word.toLowerCase()}`}
					value={<StateMark state={s.state} />}
					onOpen={onOpen}
				/>
			</Arrive>
		</Surface>
	);
}
