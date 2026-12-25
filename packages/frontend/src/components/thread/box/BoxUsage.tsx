// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext, ThreadSession } from "@prismalens/contracts";
import { Coins, Gauge } from "lucide-react";
import { useState } from "react";
import {
	formatCost,
	percentLeft,
	warnHint,
	windowLabel,
} from "@/components/usage/usage-math";
import { useNow } from "@/hooks/use-now";
import { useUsageLimits } from "@/lib/api/hooks/use-usage-orpc";
import { cacheWord, tokenCount } from "../session/session-words";
import { BoxRow, BoxUnread, BoxWait } from "./BoxRow";
import { limitTone, liveWindows } from "./box-readings";

type ThreadUsage = NonNullable<ThreadContext["usage"]>;

/** What the thread has used: tokens and cost on the row, where they went behind it. */
export function UsageRow({
	usage,
	session,
}: {
	usage: ThreadUsage | undefined;
	session: ThreadSession | undefined;
}) {
	const [open, setOpen] = useState(false);
	if (!usage || usage.turns === 0)
		return <BoxRow id="usage" icon={Coins} label="No usage yet" quiet />;
	const { tokens, costs, turns, unpricedTurns } = usage;
	// Every cost is an estimate from what the agent reported, never a bill.
	const cost =
		costs.length > 0 && unpricedTurns < turns
			? `≈ ${costs.map((c) => formatCost(c.amount, c.currency)).join(" + ")}`
			: null;
	const total = tokens.total > 0 ? tokenCount(tokens.total) : null;
	if (!total && !cost)
		return <BoxRow id="usage" icon={Coins} label="No usage reported" quiet />;
	const cache = session ? cacheWord(session.cache) : null;
	// A count the agent never sent is stored as 0, so a 0 is left out rather than claimed.
	const lines = (
		[
			["Input", tokens.input],
			["Output", tokens.output],
			["Cache read", tokens.cacheRead],
			["Cache write", tokens.cacheWrite],
		] as const
	).flatMap(([term, n]): [string, string][] =>
		n > 0 ? [[term, tokenCount(n)]] : [],
	);
	lines.push(["Turns", String(turns)]);
	if (cost && unpricedTurns > 0)
		lines.push(["Turns with no cost", String(unpricedTurns)]);
	if (cache) lines.push(["Prompt cache", cache.replace("Cache ", "")]);
	return (
		<BoxRow
			id="usage"
			factId="cost"
			icon={Coins}
			label="Usage"
			value={[total, cost].filter(Boolean).join(" · ")}
			hint={total ? `${total} tokens in this thread` : "This thread's usage"}
			meta={
				cost
					? `${cost.slice(2)} is an estimate, from what the agent reported`
					: undefined
			}
			open={open}
			onOpen={() => setOpen((o) => !o)}
		>
			<dl
				className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 py-1 pr-7 pl-8 text-meta"
				data-testid="details-usage-parts"
			>
				{lines.map(([term, value]) => (
					<div key={term} className="contents">
						<dt className="text-text-3">{term}</dt>
						<dd className="m-0 text-right text-text-2 tabular-nums">{value}</dd>
					</div>
				))}
			</dl>
		</BoxRow>
	);
}

/** The agent's plan window with the least left; the others are in its hint. */
export function LimitRow({ agent }: { agent: string | null | undefined }) {
	const limits = useUsageLimits(!!agent);
	const now = useNow(60_000) ?? Date.now();
	if (!agent)
		return <BoxRow id="limits" icon={Gauge} label="No plan limits" quiet />;
	if (!limits.data)
		return limits.isError ? (
			<BoxUnread
				id="limits"
				icon={Gauge}
				what="Plan limits"
				onRetry={() => void limits.refetch()}
			/>
		) : (
			<BoxWait icon={Gauge} />
		);
	const windows = liveWindows(limits.data, agent, now);
	const [worst] = windows;
	if (!worst) {
		const mine = limits.data.agents.find((a) => a.agent === agent);
		return (
			<BoxRow
				id="limits"
				icon={Gauge}
				label={
					mine?.empty === "no-run-yet"
						? "Limits not read yet"
						: "No plan limits"
				}
				quiet
			/>
		);
	}
	const tone = limitTone(worst);
	const [first, ...rest] = windows.map((w) => warnHint(w, now));
	return (
		<BoxRow
			id="limits"
			factId="usage"
			icon={Gauge}
			tone={tone}
			label={windowLabel(worst)}
			value={
				<span
					className={
						tone === "danger" ? "text-danger" : tone ? "text-warn" : undefined
					}
				>
					{Math.round(percentLeft(worst.usedPercent) ?? 0)}% left
				</span>
			}
			hint={first}
			meta={rest.join(" · ") || undefined}
			link={{ to: "/settings", search: { tab: "usage" } } as never}
		/>
	);
}
