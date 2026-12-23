// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Bot } from "lucide-react";
import { markLook } from "@/components/kit/marks";
import { cn } from "@/lib/utils";
import { AgentMark } from "./AgentMark";

/** An agent's mark, badged when it can't take a run; the control around it says why in words. */
export function AgentStateMark({
	agent,
	state,
	size = "chip",
}: {
	agent: string | undefined;
	state?: "signIn" | "missing";
	size?: "chip" | "rail";
}) {
	const look = state && markLook("agentReady", state);
	const box = size === "rail" ? "size-5" : "size-4";
	return (
		<span className="relative flex shrink-0">
			{agent ? (
				<AgentMark id={agent} className={box} />
			) : (
				<Bot aria-hidden className={cn(box, "text-text-3")} />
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
