// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	itemEventKey,
	type TranscriptWindow,
} from "@/components/investigation/WindowedTranscript";
import type { RunStep } from "@/components/run/run-steps";
import type { TranscriptItem } from "@/lib/investigation-events";
import type { ThreadWindow } from "@/lib/thread-window/use-thread-window";

function callsOf(e: CanonicalEvent): string[] {
	if (e.kind === "tool_result") return [e.result.toolCallId];
	if (e.kind === "agent_step")
		return e.toolCalls.map((call) => call.toolCallId);
	if (e.kind === "harness_tool_call" && e.callId) return [e.callId];
	return [];
}

/**
 * Jumps in a windowed transcript (#1101 cats 12-14): a rail tick, a find hit or a
 * `#item-` link loads the page around its item, opens the step that holds it, and
 * scrolls it into view; the rows on screen are reported back for the rail.
 */
export function useTranscriptJumps(
	win: ThreadWindow | null,
	steps: readonly RunStep[],
	hashAt: string | undefined,
	setOpenSteps: (f: (o: ReadonlySet<number>) => ReadonlySet<number>) => void,
	holdLanding: boolean,
) {
	const [target, setTarget] = useState<
		| (NonNullable<TranscriptWindow["target"]> & {
				step?: number | undefined;
		  })
		| null
	>(null);
	const [range, setRangeState] = useState<{
		first: string | null;
		last: string | null;
	}>({ first: null, last: null });
	// Compared outside React: an updater that returns the same range still schedules a
	// render, and one per streamed row chained React's nested-update limit (#1101 agent.runaway).
	const shown = useRef(range);
	const setRange = useCallback((first: string | null, last: string | null) => {
		const r = shown.current;
		if (r.first === first && r.last === last) return;
		shown.current = { first, last };
		setRangeState(shown.current);
	}, []);
	const winRef = useRef(win);
	winRef.current = win;
	const nonce = useRef(0);

	const goTo = useCallback(async (key: string, step?: number) => {
		const w = winRef.current;
		if (!w) return;
		await w.jumpTo(key);
		nonce.current++;
		setTarget({ key, nonce: nonce.current, hold: true, step });
	}, []);

	const items = win?.items;
	const [highlight, setHighlight] = useState<number | null>(null);
	const jumpStep = (n: number) => {
		const step = steps.find((s) => s.n === n);
		if (!step) return;
		const item =
			items?.find(
				(i) =>
					i.event.kind === "tool_result" &&
					i.event.result.toolCallId === step.callId,
			) ?? items?.find((i) => callsOf(i.event).includes(step.callId));
		if (item) void goTo(item.key, n);
	};

	const targetItem = target && items?.find((i) => i.key === target.key);
	const call = targetItem ? callsOf(targetItem.event)[0] : null;
	const selected = target?.quiet
		? undefined
		: (target?.step ??
			(call ? steps.find((s) => s.callId === call)?.n : undefined));
	useEffect(() => {
		if (selected === undefined || !target) {
			setHighlight(null);
			return;
		}
		setOpenSteps((o) => (o.has(selected) ? o : new Set(o).add(selected)));
		setHighlight(selected);
		const timer = window.setTimeout(() => setHighlight(null), 2400);
		return () => window.clearTimeout(timer);
	}, [target, selected, setOpenSteps]);

	// A `#item-` link lands once the server's window is in.
	const landed = useRef(false);
	const source = win?.source;
	useEffect(() => {
		if (landed.current || !hashAt || source !== "server" || !items) return;
		landed.current = true;
		const key = /^\d+$/.test(hashAt)
			? items.find((i) => i.event.seq === Number(hashAt))?.key
			: hashAt;
		if (!key) return;
		nonce.current++;
		setTarget({
			key,
			nonce: nonce.current,
			hold: holdLanding,
			quiet: !holdLanding,
		});
	}, [hashAt, source, items, holdLanding]);

	// Events a page cut, by item: a tool group's calls, or a message's own key.
	const fullFor = useMemo(() => {
		const cutByCall = new Map<string, string[]>();
		const cutKeys = new Set<string>();
		for (const it of items ?? []) {
			if (!it.cut) continue;
			cutKeys.add(it.key);
			for (const call of callsOf(it.event))
				cutByCall.set(call, [...(cutByCall.get(call) ?? []), it.key]);
		}
		return (item: TranscriptItem): (() => Promise<void>) | null => {
			const w = winRef.current;
			if (!w || cutKeys.size === 0) return null;
			const keys =
				item.kind === "tools"
					? item.callIds.flatMap((c) => cutByCall.get(c) ?? [])
					: [itemEventKey(item.key)].filter(
							(k): k is string => !!k && cutKeys.has(k),
						);
			if (keys.length === 0) return null;
			return async () => {
				await Promise.all([...new Set(keys)].map((k) => w.full(k)));
			};
		};
	}, [items]);

	return { highlight, jumpStep, target, range, setRange, goTo, fullFor };
}
