// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Info } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TOOL_LINE, ToolLineChevron, WRAPS } from "@/components/kit/ToolLine";
import { Hint } from "@/components/shared/Hint";
import { Loading, Problem } from "@/components/shared/State";
import type { TurnInputRef } from "@/lib/investigation-events";
import { lazyPart } from "@/lib/lazy";
import { cn } from "@/lib/utils";

const HEAD = "What the agent got";

/** The opened body loads on demand, off the thread's first paint (entry-budget). */
const TurnInputBody = lazyPart(
	() => import("./TurnInputBody").then((m) => m.TurnInputBody),
	<Loading rows={2} />,
	{
		failed: (retry) => (
			<Problem text="Couldn't load what it got" onRetry={retry} />
		),
	},
);

/** The fold that holds a turn's input open, by the key of the item that started the turn. */
export const turnInputFold = (itemKey: string) => `input:${itemKey}`;

/** `What the agent got · about 1.2k tokens · exact`, or that its body was not recorded. */
export function turnInputLabel(input: TurnInputRef): string {
	const tries = input.attempt > 1 ? ` · try ${input.attempt}` : "";
	if (!input.recorded) return `${HEAD} · Not recorded${tries}`;
	const tokens = Math.round(input.chars / 4);
	return `${HEAD} · about ${tokens.toLocaleString()} tokens · exact${tries}`;
}

/** Opens what the agent got from a message's details: an icon beside it, words where the phone's tap shows them. */
export function TurnInputButton({
	open,
	onToggle,
	className,
	words = false,
}: {
	open: boolean;
	onToggle: () => void;
	className?: string;
	/** Says the label on a phone, where no hint can. */
	words?: boolean;
}) {
	return (
		<Hint label={HEAD}>
			<button
				type="button"
				onClick={onToggle}
				aria-label={HEAD}
				aria-expanded={open}
				className={cn(
					"inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-control text-meta text-text-3 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11 max-md:min-w-11",
					className,
				)}
				data-testid="turn-input-open"
			>
				<Info aria-hidden className="size-3.5" />
				{words && <span className="md:hidden">{HEAD}</span>}
			</button>
		</Hint>
	);
}

/** One prompt PrismaLens sent: its line, and its body while open. */
function Input({
	input,
	agent,
	open,
	onToggle,
}: {
	input: TurnInputRef;
	agent: string;
	open: boolean;
	onToggle: () => void;
}) {
	return (
		<>
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				className={cn(TOOL_LINE, WRAPS)}
				data-testid="turn-input-label"
			>
				<span className="min-w-0 break-words text-meta text-text-3">
					{turnInputLabel(input)}
				</span>
				<ToolLineChevron open={open} />
			</button>
			{open ? <TurnInputBody input={input} agent={agent} /> : null}
		</>
	);
}

/** Every prompt a turn sent. `open` and `onToggle` hold the newest; an earlier try opens by hand. */
export function TurnInputs({
	inputs,
	agent,
	open = true,
	onToggle,
}: {
	inputs: readonly TurnInputRef[];
	agent: string;
	open?: boolean;
	onToggle: () => void;
}) {
	const [earlier, setEarlier] = useState<ReadonlyMap<string, boolean>>(
		new Map(),
	);
	return inputs.map((input, i) => {
		const newest = i === inputs.length - 1;
		const shown = newest ? open : !!earlier.get(input.inputId);
		return (
			<Input
				key={input.inputId}
				input={input}
				agent={agent}
				open={shown}
				onToggle={() =>
					newest
						? onToggle()
						: setEarlier((m) => new Map(m).set(input.inputId, !shown))
				}
			/>
		);
	});
}

/** Fired by details opening under a message: the transcript stops following its tail. */
export const HOLD_PLACE = "transcript-hold-place";

/** What a turn's prompts sent, under the message that started it; the message stays where it is. */
export function TurnInputRow({
	inputs,
	agent,
	onClose,
}: {
	inputs: readonly TurnInputRef[];
	agent: string;
	onClose: () => void;
}) {
	const row = useRef<HTMLLIElement>(null);
	// Every way in mounts this row; the transcript holds the message in place before it grows.
	useLayoutEffect(() => {
		row.current?.dispatchEvent(new Event(HOLD_PLACE, { bubbles: true }));
	}, []);
	return (
		<li ref={row} data-testid="turn-input">
			<TurnInputs
				inputs={inputs}
				agent={agent}
				onToggle={() => {
					// Its own line goes with it, so focus returns to the message.
					const from = row.current?.previousElementSibling;
					const to = from?.matches("[tabindex]")
						? from
						: from?.querySelector("[data-testid=turn-input-open]");
					onClose();
					(to as HTMLElement | null | undefined)?.focus();
				}}
			/>
		</li>
	);
}
