// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Ban, CircleCheck } from "lucide-react";
import { useState } from "react";
import { CommandText } from "@/components/kit/CommandText";
import type { RunStep } from "@/components/run/run-steps";
import { ChangeView } from "@/components/run/step-views";
import { shortPath } from "@/lib/command-text";
import { type AskRecord, askTitle } from "@/lib/run-asks";
import { changeText } from "@/lib/turn-summary";
import { cn } from "@/lib/utils";

/** More approvals in a row than this read as one count, opened on a press. */
const APART = 3;

/** More than one line ever shows, and never a whole script read aloud. */
const LINE = 200;

/** An ask you answered: what you decided, in your own words when you gave some, and on what. */
export const isAnswered = (ask: AskRecord | undefined): ask is AskRecord =>
	ask?.state === "approved" || ask?.state === "denied";

interface Shown {
	ask: AskRecord;
	/** The step it was about, whose change opens with it. */
	step?: RunStep;
	cwd?: string | null;
}

/** What was asked, on one line; a press shows it whole, with the change an edit would have made. */
function Asked({ ask, step, cwd }: Shown) {
	const [whole, setWhole] = useState(false);
	const title = askTitle(ask).replace(/^`([\s\S]*)`$/, "$1");
	const line = (
		<button
			type="button"
			aria-expanded={whole}
			onClick={() => setWhole((w) => !w)}
			className={cn(
				"min-w-0 rounded-control text-left outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-0!",
				"font-mono",
				whole
					? "basis-full whitespace-pre-wrap [overflow-wrap:anywhere]"
					: "truncate",
			)}
			data-testid="ask-receipt-what"
		>
			{whole ? (
				<CommandText text={title} lang={step?.change ? null : undefined} />
			) : (
				shortPath(title, cwd).replace(/\s+/g, " ").slice(0, LINE)
			)}
		</button>
	);
	if (!whole || !step?.change) return line;
	return (
		<>
			{line}
			<div className="min-w-0 basis-full">
				<ChangeView
					text={changeText(step.change)}
					path={step.path ?? undefined}
				/>
			</div>
		</>
	);
}

function Receipt({ ask, step, cwd }: Shown) {
	const yes = ask.state === "approved";
	const Icon = yes ? CircleCheck : Ban;
	const by = ask.source?.kind === "subagent" ? ask.source.title : null;
	return (
		<div
			className="flex min-w-0 items-start gap-2 text-meta text-text-3"
			data-testid="transcript-ask"
			data-state={ask.state}
		>
			<Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
			<span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
				{ask.reason ? (
					<span className="max-w-full [overflow-wrap:anywhere]">
						Declined:{" "}
						<span dir="auto" className="whitespace-pre-wrap text-text-1">
							{ask.reason}
						</span>
					</span>
				) : (
					<span className="shrink-0">
						{yes ? "You approved" : "You declined"}
					</span>
				)}{" "}
				<Asked ask={ask} step={step} cwd={cwd} />
				{by && <span className="shrink-0"> for {by}</span>}
			</span>
		</div>
	);
}

/** The answers given one after another, each its own line until there are many approvals. */
export function AskReceipts({
	asks,
	steps,
	cwd,
}: {
	asks: readonly AskRecord[];
	steps?: readonly RunStep[];
	cwd?: string | null;
}) {
	const [open, setOpen] = useState(false);
	const many = asks.length > APART && asks.every((a) => a.state === "approved");
	return (
		<li className="flex min-w-0 flex-col gap-1 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200">
			{many && (
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((o) => !o)}
					className="flex w-fit items-center gap-2 rounded-control text-meta text-text-3 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent"
					data-testid="ask-receipts-toggle"
				>
					<CircleCheck aria-hidden className="size-3.5 shrink-0" />
					You approved {asks.length} actions
				</button>
			)}
			{(!many || open) &&
				asks.map((a) => (
					<Receipt
						key={a.askId}
						ask={a}
						step={steps?.find((s) => s.n === a.step)}
						cwd={cwd}
					/>
				))}
		</li>
	);
}
