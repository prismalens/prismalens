// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskPermissionOption } from "@prismalens/wire";
import { KEYCAP } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { useHeldKey } from "@/hooks/use-held-key";
import { cn } from "@/lib/utils";

/** The keys that answer from where the person is, as `aria-keyshortcuts` writes them. */
export interface AnswerKeys {
	approve: string;
	decline: string;
}

/** A key's letter on its button's corner while the modifier is held: it covers nothing and moves nothing. */
function HeldKey({ keys }: { keys?: string }) {
	const letter = keys?.startsWith("Alt+") ? keys.slice(4) : undefined;
	const held = useHeldKey("Alt", !!letter);
	if (!letter || !held) return null;
	return (
		<kbd
			aria-hidden
			className={cn(
				KEYCAP,
				"pointer-events-none absolute -top-2 -right-1 z-10 text-text-1 shadow-button",
			)}
			data-testid="ask-key"
		>
			{letter}
		</kbd>
	);
}

/**
 * An approval's answers. Every place that asks draws them here, no on the left and yes on the
 * right, so the hand never meets the other one where it expects this one.
 */
export function AskAnswers({
	busy,
	approve,
	choices,
	always,
	decline,
	keys,
	className,
}: {
	busy: boolean;
	/** Absent when this ask takes no once-only yes. */
	approve?: {
		run: () => void;
		testId: string;
		variant?: "primary" | "secondary";
	};
	/** The answers the agent will remember, each as it worded it. */
	choices?: {
		options: readonly AskPermissionOption[];
		run: (option: AskPermissionOption) => void;
		testId: string;
	};
	/** Absent unless a schedule can hold this yes. */
	always?: {
		run: () => void;
		testId: string;
		/** What it covers, in its hint. */
		covers: string;
	};
	decline: {
		label: string;
		run: () => void;
		testId: string;
		/** It takes the words in the box with it, so it leads. */
		leads?: boolean;
	};
	keys?: AnswerKeys;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"ml-auto flex min-w-0 flex-wrap justify-end gap-1.5 touch:gap-y-3",
				className,
			)}
			data-ask-answers
		>
			<Hint label={decline.label} keys={keys?.decline.split("+")} when={!!keys}>
				<Button
					variant={decline.leads ? "primary" : "secondary"}
					size="sm"
					disabled={busy}
					onClick={decline.run}
					aria-keyshortcuts={keys?.decline}
					className="relative"
					data-small=""
					data-testid={decline.testId}
				>
					{decline.label}
					<HeldKey keys={keys?.decline} />
				</Button>
			</Hint>
			{choices?.options.map((o) => (
				<Button
					key={o.optionId}
					variant="secondary"
					size="sm"
					disabled={busy}
					onClick={() => choices.run(o)}
					className="h-auto min-h-6 min-w-0 shrink py-0.5 text-left whitespace-normal [overflow-wrap:anywhere]"
					data-small=""
					data-testid={choices.testId}
				>
					{o.name}
				</Button>
			))}
			{always && (
				<Hint label={always.covers}>
					<Button
						variant="secondary"
						size="sm"
						disabled={busy}
						onClick={always.run}
						aria-description={always.covers}
						data-small=""
						data-testid={always.testId}
					>
						Always allow
					</Button>
				</Hint>
			)}
			{approve && (
				<Hint label="Approve" keys={keys?.approve.split("+")} when={!!keys}>
					<Button
						variant={approve.variant ?? "primary"}
						size="sm"
						disabled={busy}
						onClick={approve.run}
						aria-keyshortcuts={keys?.approve}
						className="relative"
						data-small=""
						data-testid={approve.testId}
					>
						Approve
						<HeldKey keys={keys?.approve} />
					</Button>
				</Hint>
			)}
		</span>
	);
}
