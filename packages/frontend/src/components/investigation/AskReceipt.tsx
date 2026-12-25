// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Ban, CircleCheck } from "lucide-react";
import { useState } from "react";
import { commandSummary } from "@/lib/ask-command";
import { shortPath } from "@/lib/report-view";
import { type AskRecord, askTitle } from "@/lib/run-asks";
import { cn } from "@/lib/utils";

/** More approvals in a row than this read as one count, opened on a press. */
const APART = 3;

/** An ask you answered: what you decided, in your own words when you gave some, and on what. */
export const isAnswered = (ask: AskRecord | undefined): ask is AskRecord =>
	ask?.state === "approved" || ask?.state === "denied";

/** What was asked, on one line; a press shows it whole. */
function Asked({ ask, cwd }: { ask: AskRecord; cwd?: string | null }) {
	const [whole, setWhole] = useState(false);
	const title = askTitle(ask).replace(/^`([\s\S]*)`$/, "$1");
	const long = commandSummary(title)?.replace("Runs ", "");
	return (
		<button
			type="button"
			aria-expanded={whole}
			onClick={() => setWhole((w) => !w)}
			className={cn(
				"min-w-0 rounded-control text-left outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-0!",
				(whole || !long) && "font-mono",
				whole
					? "basis-full whitespace-pre-wrap [overflow-wrap:anywhere]"
					: "truncate",
			)}
			data-testid="ask-receipt-what"
		>
			{whole ? title : (long ?? shortPath(title, cwd).replace(/\s+/g, " "))}
		</button>
	);
}

function Receipt({ ask, cwd }: { ask: AskRecord; cwd?: string | null }) {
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
				<Asked ask={ask} cwd={cwd} />
				{by && <span className="shrink-0"> for {by}</span>}
			</span>
		</div>
	);
}

/** The answers given one after another, each its own line until there are many approvals. */
export function AskReceipts({
	asks,
	cwd,
}: {
	asks: readonly AskRecord[];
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
				asks.map((a) => <Receipt key={a.askId} ask={a} cwd={cwd} />)}
		</li>
	);
}
