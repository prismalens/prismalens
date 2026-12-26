// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ThreadContext,
	ThreadSession,
	UsageLimits,
} from "@prismalens/contracts";
import { Coins, Gauge } from "lucide-react";
import { useState } from "react";
import {
	formatCost,
	percentLeft,
	warnHint,
	windowLabel,
} from "@/components/usage/usage-math";
import { useNow } from "@/hooks/use-now";
import { cacheWord, tokenCount } from "../session/session-words";
import { BoxRow } from "./BoxRow";
import { limitTone, liveWindows } from "./box-readings";
import { useLastInTurn } from "./turn-rows";

type ThreadUsage = NonNullable<ThreadContext["usage"]>;

/** The usage row's words; null until the agent has reported tokens or a cost. */
export function usageTotals({
	tokens,
	costs,
	turns,
	unpricedTurns,
}: ThreadUsage) {
	// Every cost is an estimate from what the agent reported, never a bill.
	const cost =
		costs.length > 0 && unpricedTurns < turns
			? `≈ ${costs.map((c) => formatCost(c.amount, c.currency)).join(" + ")}`
			: null;
	const total = tokens.total > 0 ? tokenCount(tokens.total) : null;
	return turns > 0 && (total || cost) ? { total, cost } : null;
}

/** What the thread has used: tokens and cost on the row, where they went behind it. */
export function UsageRow({
	usage,
	session,
}: {
	usage: ThreadUsage;
	session: ThreadSession | undefined;
}) {
	const [open, setOpen] = useState(false);
	const totals = usageTotals(usage);
	if (!totals) return null;
	const { total, cost } = totals;
	const { tokens, turns, unpricedTurns } = usage;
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

/** The agent's plan windows, the one with the least left first; the last seen once they reset. */
export function useLimit(
	agent: string | null | undefined,
	limits: UsageLimits | undefined,
	turn: string,
) {
	const now = useNow(60_000) ?? Date.now();
	const windows = liveWindows(limits, agent, now);
	const last = useLastInTurn(windows[0] ?? null, `${turn}:${agent}`);
	return last && { worst: last.value, reset: !last.here, windows, now };
}

/** The agent's plan window with the least left; the others are in its hint. */
export function LimitRow({
	limit: { worst, reset, windows, now },
}: {
	limit: NonNullable<ReturnType<typeof useLimit>>;
}) {
	if (reset)
		return (
			<BoxRow
				id="limits"
				icon={Gauge}
				label={windowLabel(worst)}
				value="Just reset"
				quiet
			/>
		);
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
