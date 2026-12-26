// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Bot } from "lucide-react";
import { markLook } from "@/components/kit/marks";
import { MARK_SIZE } from "@/components/shared/mark-size";
import { cn } from "@/lib/utils";
import { AgentMark } from "./AgentMark";

/** An agent's mark, badged when it can't take a run; the control around it says why in words. */
export function AgentStateMark({
	agent,
	state,
}: {
	agent: string | undefined;
	state?: "signIn" | "missing";
}) {
	const look = state && markLook("agentReady", state);
	return (
		<span className="relative flex shrink-0">
			{agent ? (
				<AgentMark id={agent} size="row" />
			) : (
				<Bot aria-hidden className={cn(MARK_SIZE.row, "text-text-3")} />
			)}
			{look && (
				<span
					data-testid="agent-state-badge"
					className="absolute -right-1 -bottom-1 flex rounded-full bg-surface-1 p-px"
				>
					<look.icon
						aria-hidden
						className={cn("size-2.5 stroke-[2.5]", look.className)}
					/>
				</span>
			)}
		</span>
	);
}
