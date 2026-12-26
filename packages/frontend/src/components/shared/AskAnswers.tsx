// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronDown } from "lucide-react";
import { KEYCAP } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useHeldKey } from "@/hooks/use-held-key";
import type { AlwaysOffer } from "@/lib/ask-lines";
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

/** Where Always allow counts: a pick answers at once. */
function AlwaysWhere({
	place,
	busy,
	run,
	testId,
}: {
	place: NonNullable<AlwaysOffer["place"]>;
	busy: boolean;
	run: (everywhere: boolean) => void;
	testId: string;
}) {
	return (
		<DropdownMenu>
			<Hint label="Where to always allow">
				<DropdownMenuTrigger asChild>
					<Button
						variant="secondary"
						size="icon-xs"
						disabled={busy}
						aria-label="Where to always allow"
						className="rounded-l-none"
						data-small=""
						data-testid={testId}
					>
						<ChevronDown aria-hidden />
					</Button>
				</DropdownMenuTrigger>
			</Hint>
			<DropdownMenuContent align="end">
				<DropdownMenuItem
					onSelect={() => run(false)}
					data-testid={`${testId}-own`}
				>
					{place === "project" ? "This project" : "This thread"}
				</DropdownMenuItem>
				<DropdownMenuItem
					onSelect={() => run(true)}
					data-testid={`${testId}-every`}
				>
					Every project
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/**
 * An approval's answers. Every place that asks draws them here, no on the left and yes on the
 * right, so the hand never meets the other one where it expects this one.
 */
export function AskAnswers({
	busy,
	approve,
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
	/** Absent when no standing yes can be held. */
	always?:
		| (AlwaysOffer & {
				run: (everywhere: boolean) => void;
				testId: string;
		  })
		| null;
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
			{always && (
				<span className="flex gap-px">
					<Hint label={always.covers}>
						<Button
							variant="secondary"
							size="sm"
							disabled={busy}
							onClick={() => always.run(false)}
							aria-description={always.covers}
							className={cn(always.place && "rounded-r-none")}
							data-small=""
							data-testid={always.testId}
						>
							Always allow
						</Button>
					</Hint>
					{always.place && (
						<AlwaysWhere
							place={always.place}
							busy={busy}
							run={always.run}
							testId={`${always.testId}-where`}
						/>
					)}
				</span>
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
