// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentState } from "@prismalens/contracts";
import { Mark } from "@/components/kit/Mark";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { TOOL_LINE, ToolLineChevron } from "@/components/kit/ToolLine";
import { Ring } from "@/components/shared/Ring";
import { SUBAGENT_WORD, type SubagentView } from "@/lib/subagents";
import { cn } from "@/lib/utils";

/** The `run` mark: the ring while it works, else its end's shape; the word rides in the hint. */
export function SubagentMark({
	state,
	testId,
}: {
	state: SubagentState;
	testId?: string;
}) {
	return (
		<Mark
			id="run"
			state={state}
			word={SUBAGENT_WORD[state]}
			glyph={state === "running" ? <Ring /> : undefined}
			testId={testId}
		/>
	);
}

/** A step in words a person reads; a bare tool name or a raw command says nothing here. */
function describedStep(step: string | null): string | null {
	return step && /\s/.test(step.trim()) && !/[|<>;$`{}\\=]|\s-/.test(step)
		? step
		: null;
}

/** One sub-agent's node in the transcript (#1025): title, state and last step; it opens its view. */
export function SubagentNode({
	agent,
	onOpen,
}: {
	agent: SubagentView;
	onOpen?: (sessionId: string) => void;
}) {
	const step = describedStep(agent.step);
	const body = (
		<>
			<span className="flex size-3.5 shrink-0 items-center justify-center">
				<SubagentMark state={agent.state} testId="subagent-state" />
			</span>
			<Text
				overflow="truncate"
				className={cn("text-text-1", step && "max-w-[60%] shrink-0")}
			>
				{agent.title}
			</Text>
			{step && (
				<span
					className="min-w-0 truncate text-text-3"
					data-testid="subagent-step"
				>
					{step}
				</span>
			)}
		</>
	);
	const look = TOOL_LINE;
	return (
		<Surface
			id="subagent.node"
			ctx={{
				title: agent.title,
				onOpen: onOpen ? () => onOpen(agent.sessionId) : undefined,
				facts: { is: { openable: !!onOpen } },
			}}
		>
			<li
				className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
				data-testid="transcript-subagent"
				data-state={agent.state}
			>
				{onOpen ? (
					<button
						type="button"
						onClick={() => onOpen(agent.sessionId)}
						className={cn(look, "max-md:min-h-11")}
						data-testid="subagent-open"
					>
						{body}
						<span className="flex-1" />
						<ToolLineChevron open={false} />
					</button>
				) : (
					<div className={look}>{body}</div>
				)}
			</li>
		</Surface>
	);
}
