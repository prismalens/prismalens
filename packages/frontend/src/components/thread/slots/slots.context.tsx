// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import { useEffect, useMemo, useRef, useState } from "react";
import { useInvestigationEventsHistory } from "@/lib/api/hooks/use-investigation-events";
import { useInvestigation } from "@/lib/api/hooks/use-investigations-orpc";
import { useCompactSession } from "@/lib/api/hooks/use-session-orpc";
import type { ContextBreakdown } from "@/lib/context-breakdown";
import { useContextMeterSignal } from "@/lib/context-meter";
import { formatClock } from "@/lib/format-time";
import { lazyPart } from "@/lib/lazy";

// The context meter loads when drawn (#1101 category 12).
const ContextMeter = lazyPart(() =>
	import("@/components/thread/session/ContextMeter").then(
		(m) => m.ContextMeter,
	),
);

import type { LaneSlots, SlotContext } from "./types";

/** The context meter in the composer footer, on every thread (#1101 cat 11). */
export function useContextSlots(ctx: SlotContext): LaneSlots {
	return ctx.page === "thread" && ctx.threadId
		? {
				composerFooter: (
					<ThreadContextMeter
						threadId={ctx.threadId}
						live={ctx.live}
						unseen={!!ctx.contextInBox}
					/>
				),
			}
		: {};
}

function ThreadContextMeter({
	threadId,
	live,
	unseen,
}: {
	threadId: string;
	live: boolean;
	/** Context stands elsewhere on screen. Unseen or with no number, `/context` still opens the dialog. */
	unseen: boolean;
}) {
	const inv = useInvestigation(threadId).data;
	const events = useInvestigationEventsHistory(threadId).data;
	const compact = useCompactSession(threadId);
	const [open, setOpen] = useState(false);
	const signal = useContextMeterSignal();
	const seen = useRef(signal);
	useEffect(() => {
		if (signal !== seen.current) {
			seen.current = signal;
			setOpen(true);
		}
	}, [signal]);
	const usage = inv?.usage ?? null;
	const facts = inv?.harness
		? HARNESS_REGISTRY[inv.harness as HarnessId]
		: undefined;
	// Warm until its TTL runs out; an unknown cache counts as cold an hour idle (API `UNKNOWN_IDLE_MS`).
	const session = inv?.session;
	const ttl =
		session?.cache === "warm"
			? facts?.cacheTtlMinutes
			: session?.cache === "unknown"
				? 60
				: null;
	const cacheUntil =
		session && ttl
			? formatClock(
					new Date(
						Date.parse(session.lastActivityAt) + ttl * 60_000,
					).toISOString(),
				)
			: null;
	// The breakdown's code loads when the meter opens, off the first paint (entry-budget).
	const [breakdown, setBreakdown] = useState<ContextBreakdown | null>(null);
	const [breakdownFailed, setBreakdownFailed] = useState(false);
	useEffect(() => {
		if (!open || !events) {
			setBreakdown(null);
			setBreakdownFailed(false);
			return;
		}
		let live = true;
		// An agent that reports no usage still gets the record's own estimate (#1101 11.2).
		void import("@/lib/context-breakdown").then(
			(m) => {
				if (!live) return;
				setBreakdownFailed(false);
				setBreakdown(m.contextBreakdown(events, usage ?? { used: 0, size: 0 }));
			},
			() => {
				if (live) setBreakdownFailed(true);
			},
		);
		return () => {
			live = false;
		};
	}, [open, usage, events]);
	return (
		// The meter's own height from the start: it loads later, and the box above must not move then.
		<div
			className="flex min-h-6 justify-end max-md:min-h-9"
			data-testid="context-slot"
		>
			<ContextMeter
				usage={usage}
				session={inv?.session}
				cacheUntil={cacheUntil}
				agent={facts?.label}
				autoAt={facts?.autoCompactPercent}
				breakdown={breakdown}
				breakdownFailed={breakdownFailed}
				compactTakesFocus={facts?.compactTakesFocus}
				unseen={unseen || !usage}
				open={open}
				onOpenChange={setOpen}
				onCompact={(focus) =>
					compact.mutate(focus, { onSuccess: () => setOpen(false) })
				}
				compacting={compact.isPending}
				running={live}
			/>
		</div>
	);
}
