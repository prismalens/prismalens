// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunUsage, ThreadSession } from "@prismalens/contracts";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Block } from "@/components/kit/Block";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { contextBreakdownBlock } from "@/components/thread/session/context.blocks";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogFooter,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
	CATEGORY_LABEL,
	type ContextBreakdown,
	type ContextCategory,
} from "@/lib/context-breakdown";
import { cn } from "@/lib/utils";
import { MeterRing } from "./MeterRing";
import {
	cacheWord,
	meterLine,
	meterPercent,
	tokenCount,
} from "./session-words";

export { MeterRing };

/**
 * The composer footer's context meter (#1101 cat 11): always shown, the share of the window
 * in use, warning before the agent compacts by itself; it and `/context` open the breakdown
 * in a dialog, where a category opens the items that fill it.
 */
export function ContextMeter({
	usage,
	session,
	agent = "The agent",
	autoAt,
	breakdown,
	breakdownFailed = false,
	cacheUntil,
	compactTakesFocus = false,
	open,
	onOpenChange,
	onCompact,
	compacting = false,
	running = false,
	unseen = false,
}: {
	/** Null when the agent has reported no usage: the meter says so, never zero. */
	usage: Pick<RunUsage, "used" | "size"> | null;
	session?: Pick<ThreadSession, "cache" | "compactCommand"> | null;
	agent?: string;
	/** The percent of the window where the agent compacts by itself; null when not known. */
	autoAt?: number | null;
	breakdown?: ContextBreakdown | null;
	/** The breakdown's code did not load. */
	breakdownFailed?: boolean;
	/** When a warm cache goes cold, for "Cache warm until 14:05". */
	cacheUntil?: string | null;
	/** UI 1's registry flag: this agent's compact command takes a focus. */
	compactTakesFocus?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	onCompact?: (instructions?: string) => void;
	compacting?: boolean;
	/** The API refuses a compaction while a turn runs. */
	running?: boolean;
	/** Its button keeps its place and is not drawn. */
	unseen?: boolean;
}) {
	const [focus, setFocus] = useState("");
	const [picked, setPicked] = useState<ContextCategory | null>(null);
	// The parent closes it too (after Compact); every close starts the next open on the overview.
	useEffect(() => {
		if (!open) setPicked(null);
	}, [open]);
	const percent = usage ? meterPercent(usage.used, usage.size) : 0;
	const cache = session ? cacheWord(session.cache) : null;
	const canCompact = !!session?.compactCommand && !!onCompact;
	const autoTokens =
		usage && autoAt ? Math.round((usage.size * autoAt) / 100) : null;
	const pickedRow = breakdown?.rows.find((r) => r.category === picked);
	// The pressed button unmounts on each step, so focus moves to its counterpart.
	const drill = useRef<HTMLDivElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	const was = useRef<ContextCategory | null>(null);
	useEffect(() => {
		const from = was.current;
		was.current = picked;
		if (picked === from) return;
		drill.current
			?.querySelector<HTMLElement>(
				picked
					? '[data-testid="context-back"]'
					: `[data-testid="context-category-${from}"]`,
			)
			?.focus();
	}, [picked]);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) setPicked(null);
				onOpenChange?.(next);
			}}
		>
			<DialogTrigger asChild>
				<button
					type="button"
					aria-label={
						usage
							? `Context ${percent} percent used`
							: "Context use not reported"
					}
					className={cn(
						"flex h-6 items-center gap-1 rounded-control px-1 text-meta text-text-3 tabular-nums hover:bg-surface-3 hover:text-text-1",
						unseen && "invisible",
					)}
					data-testid="context-meter"
					data-reported={usage ? "" : undefined}
				>
					<MeterRing percent={percent} autoAt={usage ? autoAt : null} />
					{/* The ring carries the share; the words are the ratio alone, as a mark. */}
					{usage
						? `${tokenCount(usage.used)}/${tokenCount(usage.size)}`
						: "Context"}
				</button>
			</DialogTrigger>
			<DialogContent
				size="sm"
				className="flex flex-col gap-3 overflow-hidden"
				data-testid="context-meter-dialog"
				// `/context` opens it from the composer: closing goes back there, not to the meter.
				onOpenAutoFocus={() => {
					opener.current = document.activeElement as HTMLElement | null;
				}}
				onCloseAutoFocus={(e) => {
					const to = opener.current;
					opener.current = null;
					if (to?.isConnected && to !== document.body) {
						e.preventDefault();
						to.focus();
					}
				}}
			>
				<DialogTitle className="shrink-0">Context</DialogTitle>
				<DialogBody>
					<div ref={drill} className="contents">
						<p
							className="text-body text-text-1"
							data-testid="context-meter-line"
						>
							{usage
								? `${meterLine(usage.used, usage.size)} (${percent}%)`
								: breakdown?.rows.length
									? `${agent} does not report its context use; this thread holds about ${tokenCount(breakdown.used)}.`
									: `${agent} does not report its context use.`}
						</p>
						{usage && (
							<p
								className="text-meta text-text-3"
								data-testid="context-meter-auto-line"
							>
								{/* Past the point it still reads full: compaction runs inside a turn, never while idle (#1101 cat 11). */}
								{autoTokens && usage.used >= autoTokens
									? `Past its compaction point, ${tokenCount(autoTokens)} (${autoAt}%): it compacts during its next turn${canCompact ? ", or Compact now" : ""}.`
									: autoTokens
										? `Compacts by itself at ${tokenCount(autoTokens)} (${autoAt}%)`
										: "Its automatic compaction point is not reported"}
							</p>
						)}
						{breakdownFailed ? (
							<p
								className="text-meta text-text-3"
								data-testid="context-breakdown-failed"
							>
								Breakdown didn't load
							</p>
						) : pickedRow ? (
							<CategoryItems row={pickedRow} onBack={() => setPicked(null)} />
						) : (
							breakdown &&
							breakdown.rows.length > 0 && (
								<ContextTable breakdown={breakdown} onPick={setPicked} />
							)
						)}
					</div>
					<p
						className="text-meta text-text-3"
						data-testid="context-meter-cache"
					>
						{cache === "Cache warm" && cacheUntil
							? `Cache warm until ${cacheUntil}`
							: cache === "Cache cold"
								? "Cache cold: the next send rereads it all"
								: cacheUntil
									? `Cache not reported; counts as cold from ${cacheUntil}`
									: (cache ?? "Cache state not reported")}
					</p>
				</DialogBody>
				{canCompact && (
					<form
						className="grid shrink-0 gap-2"
						onSubmit={(e) => {
							e.preventDefault();
							onCompact?.(compactTakesFocus ? focus : undefined);
						}}
					>
						{compactTakesFocus && (
							<Textarea
								value={focus}
								onChange={(e) => setFocus(e.target.value)}
								placeholder="What to keep (optional)"
								aria-label="What to keep"
								rows={2}
								maxLength={2000}
								data-testid="context-meter-focus"
							/>
						)}
						<DialogFooter>
							<Button
								type="submit"
								variant="secondary"
								size="sm"
								disabled={compacting || running}
								data-testid="context-meter-compact"
							>
								{compacting ? "Compacting" : "Compact"}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}

/** One category's items, largest first, with the way back to every category. */
function CategoryItems({
	row,
	onBack,
}: {
	row: ContextBreakdown["rows"][number];
	onBack: () => void;
}) {
	return (
		<div className="grid gap-1.5" data-testid="context-category-items">
			<span className="flex min-w-0 items-center gap-1">
				<Button
					variant="ghost"
					size="sm"
					onClick={onBack}
					data-testid="context-back"
				>
					<ChevronLeft aria-hidden />
					All categories
				</Button>
			</span>
			<p className="flex min-w-0 gap-2 text-body font-medium text-text-1">
				<span className="min-w-0 flex-1 truncate">
					{CATEGORY_LABEL[row.category]}
				</span>
				<span className="shrink-0 tabular-nums">{tokenCount(row.tokens)}</span>
			</p>
			{row.items.map((it) => (
				<p
					// Merged by label within a category, so a label names one row.
					key={it.label}
					className="flex min-w-0 gap-2 text-meta"
					data-testid="context-category-item"
				>
					<span className="min-w-0 flex-1 truncate text-text-2">
						{it.label}
					</span>
					<span className="shrink-0 text-text-1 tabular-nums">
						{tokenCount(it.tokens)}
					</span>
				</p>
			))}
		</div>
	);
}

/** A share under one percent reads "<1%", never "0%" beside a non-zero count. */
const percentWord = (p: number, tokens: number) =>
	tokens > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`;

/** `/context`: each category with tokens and percent, then the largest items; a category opens its items. */
export function ContextTable({
	breakdown,
	onPick,
}: {
	breakdown: ContextBreakdown;
	onPick?: (category: ContextCategory) => void;
}) {
	const lines = [
		...breakdown.rows.map(
			(r) =>
				`${CATEGORY_LABEL[r.category]}\t${tokenCount(r.tokens)}\t${percentWord(r.percent, r.tokens)}`,
		),
		...(breakdown.estimateOnly ? [] : [`Free\t${tokenCount(breakdown.free)}`]),
		...breakdown.largest.map((it) => `${it.label}\t${tokenCount(it.tokens)}`),
	];
	return (
		<Block
			spec={contextBreakdownBlock}
			data={{ lines }}
			className="grid gap-1.5"
			testId="context-breakdown"
		>
			{(chrome) => (
				<>
					<div className="flex items-start gap-1">
						<table className="min-w-0 flex-1 text-meta tabular-nums">
							<tbody>
								{breakdown.rows.map((r) => (
									<tr key={r.category} data-category={r.category}>
										{onPick && r.items.length > 0 ? (
											// The whole row opens a category with items, so its numbers are part of the button's name.
											// `after:hidden` makes it a 48 px box on touch, not a 36 px button (tokens.css).
											<td colSpan={3} className="py-0">
												<button
													type="button"
													onClick={() => onPick(r.category)}
													className="-mx-1 grid min-h-6 after:hidden w-[calc(100%+0.5rem)] grid-cols-[minmax(0,1fr)_auto_3rem] items-center gap-x-2 rounded-control px-1 text-left hover:bg-surface-3"
													data-testid={`context-category-${r.category}`}
												>
													<span className="flex min-w-0 items-center gap-1 text-text-2">
														<span className="truncate">
															{CATEGORY_LABEL[r.category]}
														</span>
														<ChevronRight
															aria-hidden
															className="size-3.5 shrink-0 text-text-3"
														/>
													</span>
													<span className="text-right text-text-1">
														{tokenCount(r.tokens)}
													</span>
													<span className="text-right text-text-3">
														{percentWord(r.percent, r.tokens)}
													</span>
												</button>
											</td>
										) : (
											<>
												<td className="py-0.5 text-text-2">
													{CATEGORY_LABEL[r.category]}
												</td>
												<td className="py-0.5 text-right text-text-1">
													{tokenCount(r.tokens)}
												</td>
												<td className="w-12 py-0.5 text-right text-text-3">
													{percentWord(r.percent, r.tokens)}
												</td>
											</>
										)}
									</tr>
								))}
								{!breakdown.estimateOnly && (
									<tr>
										<td className="py-0.5 text-text-3">Free</td>
										<td className="py-0.5 text-right text-text-3">
											{tokenCount(breakdown.free)}
										</td>
										<td />
									</tr>
								)}
							</tbody>
						</table>
						{chrome}
					</div>
					{breakdown.largest.length > 0 && (
						<div className="grid gap-0.5" data-testid="context-largest">
							<p className="text-meta text-text-3">Largest items</p>
							{breakdown.largest.map((it, i) => (
								<p
									// Items may repeat a label; the order is the identity.
									// biome-ignore lint/suspicious/noArrayIndexKey: ranked list
									key={i}
									className="flex min-w-0 gap-2 text-meta"
								>
									<Text overflow="truncate" className="flex-1 text-text-2">
										{it.label}
									</Text>
									<span className="shrink-0 text-text-1 tabular-nums">
										{tokenCount(it.tokens)}
									</span>
								</p>
							))}
						</div>
					)}
					<Hint
						label={
							breakdown.estimateOnly
								? "The agent reports no usage; this counts the thread's own record"
								: "The agent reports only the total"
						}
					>
						<p className="self-start text-meta text-text-3">Estimated</p>
					</Hint>
					{breakdown.trim && (
						<p className="text-meta text-text-2" data-testid="context-trim">
							{breakdown.trim}
						</p>
					)}
				</>
			)}
		</Block>
	);
}
