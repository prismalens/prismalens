// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunUsage } from "@prismalens/contracts";
import { Gauge } from "lucide-react";
import { AgentMark } from "@/components/agent/AgentMark";
import { Count } from "@/components/shared/Stay";
import { Skeleton } from "@/components/ui/skeleton";
import { agentFacts } from "@/lib/agent-facts";
import { cn } from "@/lib/utils";
import { meterPercent, tokenCount } from "../session/session-words";
import { BoxRow } from "./BoxRow";
import { contextTone } from "./box-readings";

const BAR = { danger: "bg-danger", warn: "bg-warn" } as const;
const TEXT = { danger: "text-danger", warn: "text-warn" } as const;

/** How full the agent's context is; it opens the Usage page, where the numbers are. */
export function ContextRow({
	agent,
	reading,
	autoAt,
	waits,
}: {
	/** Null until its session starts. */
	agent: string | null;
	reading: RunUsage | null;
	/** With no reading: the first number is on its way. Else this agent reports none. */
	waits: boolean;
	/** Where the agent compacts by itself, in percent. */
	autoAt: number | null | undefined;
}) {
	const name = agent ? (agentFacts(agent)?.label ?? agent) : "The agent";
	const tone = reading ? contextTone(reading, autoAt) : undefined;
	const percent =
		reading && Math.round(meterPercent(reading.used, reading.size));
	return (
		<BoxRow
			id="context"
			factId="context"
			part="context"
			is={reading ? (tone ?? "normal") : waits ? "loading" : "unreported"}
			icon={Gauge}
			mark={agent ? <AgentMark id={agent} /> : undefined}
			label="Context"
			hint={
				reading
					? `${name}: ${tokenCount(reading.used)} of ${tokenCount(reading.size)}`
					: waits
						? `${name}. The first number is on its way`
						: `${name} does not report how full its context is`
			}
			meta={reading && autoAt ? `Compacts by itself at ${autoAt}%` : undefined}
			value={
				percent === null ? (
					waits ? (
						<Skeleton className="h-2.5 w-26" />
					) : (
						"Not reported"
					)
				) : (
					<span className="flex items-center gap-2">
						<span
							aria-hidden
							className="relative h-1 w-16 overflow-hidden rounded-full bg-surface-4"
						>
							<span
								className={cn(
									"absolute inset-y-0 left-0 rounded-full transition-[width,background-color] duration-(--dur-slow) ease-(--ease-out)",
									tone ? BAR[tone] : "bg-text-3",
								)}
								style={{ width: `${Math.min(percent, 100)}%` }}
							/>
						</span>
						<span className={cn("flex w-8 justify-end", tone && TEXT[tone])}>
							<Count>{`${percent}%`}</Count>
						</span>
					</span>
				)
			}
			link={{ to: "/settings", search: { tab: "usage" } } as never}
		/>
	);
}
