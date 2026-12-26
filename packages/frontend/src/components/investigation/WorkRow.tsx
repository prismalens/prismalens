// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ArrowDown,
	Brain,
	MessageCircleQuestion,
	ShieldAlert,
	Wrench,
	X,
} from "lucide-react";
import {
	memo,
	type ReactNode,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { TOOL_LINE, ToolLineChevron } from "@/components/kit/ToolLine";
import { PlMark } from "@/components/run/PlMark";
import type { RunStep } from "@/components/run/run-steps";
import { failLine, StepCard, stepWords } from "@/components/run/StepCard";
import { Ring } from "@/components/shared/Ring";
import { clockNow, subscribeClock, useSecondClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/format-time";
import { seconds, type TranscriptItem } from "@/lib/investigation-events";
import { plLabel, plSummary } from "@/lib/pl-tools";
import { useRenderProbe } from "@/lib/render-probe";
import { shortPath } from "@/lib/report-view";
import { type AskRecord, refusedVerb } from "@/lib/run-asks";
import { STALE_AFTER_S } from "@/lib/run-staleness";
import { NODE_ICON } from "@/lib/spine";
import {
	capital,
	didOf,
	listed,
	sayDid,
	segmentSummary,
} from "@/lib/transcript-work";
import { cn } from "@/lib/utils";
import { FailMark } from "./FailMark";
import { useFold } from "./fold-state";

const ENTER =
	"motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200";

/** An opened segment longer than this shows its ends and folds the middle (#811). */
const FOLD_OVER = 30;
const FOLD_KEEP = 10;

/** A segment's own steps, and the ask on each; kept by identity while unchanged. */
export interface GroupSteps {
	own: RunStep[];
	asks: (AskRecord | undefined)[];
}

/** What a segment's row knows of the run's steps; every field is stable while its own steps are. */
export interface RowSteps {
	hasSteps: boolean;
	group?: GroupSteps;
	open: ReadonlySet<number>;
	flagged: ReadonlySet<number>;
	highlight: number | null;
	onToggle?: (n: number) => void;
	onSeeFlag?: () => void;
	fileOf?: (s: RunStep) => { sha: string } | null;
	onOpenFile?: (s: RunStep) => void;
}

/** The icon of what the segment did most. */
function SegmentIcon({ own }: { own: readonly RunStep[] }) {
	const counts = new Map<NonNullable<RunStep["node"]>, number>();
	for (const s of own) {
		const node = s.node ?? "command";
		counts.set(node, (counts.get(node) ?? 0) + 1);
	}
	const top = Array.from(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
	const Icon = top ? NODE_ICON[top] : Wrench;
	return (
		<Icon aria-hidden className="size-3.5 shrink-0 stroke-[1.75] text-text-3" />
	);
}

/**
 * What the steps did, in words: files changed by name, then what the agent said each was
 * for, else the files it read. Empty when too few steps can say it.
 */
function workWords(own: readonly RunStep[], cwd?: string | null): string {
	const edits = new Set<string>();
	const said = new Set<string>();
	const reads = new Set<string>();
	let named = 0;
	for (const s of own) {
		const { text, mono } = stepWords(s, cwd);
		if (!mono) said.add(text);
		else if (s.node === "edit" && s.ok !== false) edits.add(text);
		else if (s.node === "read") reads.add(text);
		else continue;
		named++;
	}
	// One name out of many steps would pass for what they were all about.
	if (named * 2 < own.length) return "";
	const parts = [
		...(edits.size ? [`Edited ${listed(Array.from(edits), edits.size)}`] : []),
		...said,
	];
	if (reads.size) parts.push(`Read ${listed(Array.from(reads), reads.size)}`);
	return parts.slice(0, 4).join(" · ");
}

/** The first line of the agent's thinking, its Markdown marks dropped. */
function thoughtLine(text: string): string {
	const line = text.split("\n").find((l) => l.trim()) ?? "";
	return line.replace(/^[#>\s-]+|\*\*|`/g, "").trim();
}

function ThoughtRow({
	item,
	nested,
}: {
	item: Extract<TranscriptItem, { kind: "thought" }>;
	nested?: boolean;
}) {
	const [open, toggle] = useFold(`thought:${item.key}`, false);
	const label =
		item.seconds > 0 ? `Thought for ${formatElapsed(item.seconds)}` : "Thought";
	const icon = (
		<Brain
			aria-hidden
			className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
		/>
	);
	return (
		<li className={cn(nested && "pl-[22px]")} data-testid="transcript-thought">
			{item.text ? (
				<>
					<button
						type="button"
						onClick={toggle}
						aria-expanded={open}
						className={TOOL_LINE}
						data-testid="thought-toggle"
					>
						{icon}
						<span className="shrink-0">{label}</span>
						{!open && (
							<span className="min-w-0 truncate text-text-3">
								{thoughtLine(item.text)}
							</span>
						)}
						<span className="flex-1" />
						<ToolLineChevron open={open} />
					</button>
					{open && (
						<p
							className="m-0 pb-1 pl-[22px] whitespace-pre-wrap text-body text-text-2 [overflow-wrap:anywhere]"
							data-testid="thought-text"
						>
							{item.text.replace(/\*\*/g, "")}
						</p>
					)}
				</>
			) : (
				<span className="flex h-7 min-w-0 items-center gap-2 text-body text-text-2">
					{icon}
					{label}
				</span>
			)}
		</li>
	);
}

function GatewayRow({
	item,
	nested,
}: {
	item: Extract<TranscriptItem, { kind: "gateway" }>;
	nested?: boolean;
}) {
	return (
		<li
			className={cn(TOOL_LINE, "hover:text-text-2", nested && "pl-[22px]")}
			data-testid="transcript-gateway"
			data-node={item.node}
		>
			<span
				className={cn(
					"flex size-3.5 shrink-0 items-center justify-center",
					item.failed ? "text-danger" : "text-text-3",
				)}
			>
				{item.failed ? (
					<X aria-label="Failed" className="size-3.5 stroke-[2]" />
				) : (
					<PlMark />
				)}
			</span>
			<span className="min-w-0 shrink-0 truncate">
				{plLabel(item.name, item.input, item.failed ? "failed" : "done")}
			</span>
			{item.outcome && (
				<span
					className={cn(
						"min-w-0 flex-1 truncate",
						item.failed ? "text-danger" : "text-text-3",
					)}
				>
					{item.outcome}
				</span>
			)}
		</li>
	);
}

/** Seconds since `since`, on the shared clock in its own leaf (#874). */
function Elapsed({ since, min = 2 }: { since: string; min?: number }) {
	const now = useSecondClock();
	const s = now === null ? 0 : seconds(since, now);
	return s < min ? null : (
		<span className="shrink-0 text-meta text-text-3 tabular-nums">
			{formatElapsed(s)}
		</span>
	);
}

/** `Thinking` until the thread's status calls it quiet, in the status's own words. */
function ThinkingWord({
	item,
	waitsOn,
}: {
	item: Extract<TranscriptItem, { kind: "thinking" }>;
	waitsOn: number;
}) {
	useRenderProbe("ThinkingLine");
	// A yes or no, so the word is drawn again only when it changes.
	const silent = useSyncExternalStore(
		subscribeClock,
		() => seconds(item.since, clockNow()) > STALE_AFTER_S,
		() => false,
	);
	// The thread's status says when it is quiet; a view without one goes by the record.
	const quiet = !waitsOn && (item.quiet === undefined ? silent : !!item.quiet);
	return (
		<span
			className={cn("shrink-0", quiet ? "text-warn" : "text-text-1")}
			data-testid="transcript-thinking"
			data-quiet={quiet ? "" : undefined}
		>
			{quiet
				? "Working, quiet"
				: waitsOn
					? `Waiting for ${waitsOn} ${waitsOn === 1 ? "sub-agent" : "sub-agents"}`
					: "Thinking"}
		</span>
	);
}

/** The agent's own question, where it stopped for it: the dock holds the answers. */
function QuestionLine({ askId }: { askId: string }) {
	return (
		<WaitLine
			icon={<MessageCircleQuestion aria-hidden className={WAIT_ICON} />}
			askId={askId}
			testId="transcript-question"
		>
			Asked a question
		</WaitLine>
	);
}

/** The dock card answering this ask: into view, focus on the answer it leads with. */
export function goToAsk(askId: string) {
	const card = document.querySelector<HTMLElement>(
		`[data-ask-id="${CSS.escape(askId)}"]`,
	);
	card?.scrollIntoView({ block: "nearest" });
	(
		card?.querySelector<HTMLElement>(
			'[data-testid="ask-dock-allow"]:not(:disabled)',
		) ??
		card?.querySelector<HTMLElement>(
			"button[aria-keyshortcuts]:not(:disabled)",
		) ??
		card?.querySelector<HTMLElement>("button:not(:disabled)")
	)?.focus();
}

const WAIT_ICON = "size-3.5 shrink-0 stroke-[1.75]";

/** Where the agent waits on you: one line, and the way to the answer in the dock (#1101 cat 8). */
function WaitLine({
	icon,
	askId,
	testId,
	children,
}: {
	icon: ReactNode;
	askId: string;
	testId: string;
	children: ReactNode;
}) {
	return (
		<li
			className={cn(
				"flex min-h-7 min-w-0 items-center gap-2 max-[280px]:gap-1 text-body text-warn",
				ENTER,
			)}
			data-testid={testId}
		>
			{icon}
			<span className="min-w-0 truncate max-[280px]:text-meta">{children}</span>
			<button
				type="button"
				onClick={() => goToAsk(askId)}
				className="inline-flex shrink-0 items-center gap-1 rounded-control px-1 max-[280px]:px-0 text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
				data-testid="transcript-ask-go"
			>
				<span className="max-[280px]:sr-only">Answer</span>
				<ArrowDown aria-hidden className="size-3.5" />
			</button>
		</li>
	);
}

/** What was asked stands only in the dock while it waits; here is where it was asked. */
export function AskLine({ ask }: { ask: AskRecord }) {
	return (
		<WaitLine
			icon={<ShieldAlert aria-hidden className={WAIT_ICON} />}
			askId={ask.askId}
			testId="transcript-ask-ref"
		>
			Asked for approval
		</WaitLine>
	);
}

type ToolsItem = Extract<TranscriptItem, { kind: "tools" }>;

/** Pulls a work row up to the work above it, past the gap every row starts with. */
export const TIGHT = "-mt-3";

/**
 * Everything the agent did between two things it said, as one line that opens to its
 * thoughts and steps in order. The live one always ends in what runs now.
 */
export const WorkRow = memo(function WorkRow({
	foldKey,
	items,
	cwd,
	agent,
	live: working,
	waitsOn = 0,
	fullOf,
	tight,
	...steps
}: RowSteps & {
	/** The row above is work too: no gap between them. */
	tight?: boolean;
	foldKey: string;
	items: readonly TranscriptItem[];
	cwd?: string | null;
	agent: string;
	/** The run works in this segment now. */
	live: boolean;
	/** Sub-agents the run waits for while it has nothing of its own to do. */
	waitsOn?: number;
	/** A shortened output's loader, by the item that holds it. */
	fullOf?: (item: TranscriptItem) => (() => Promise<void>) | null;
}) {
	useRenderProbe("StepGroup", { items, group: steps.group });
	const [unfolded, setUnfolded] = useState(false);
	const [expanded, , setExpanded] = useFold(`group:${foldKey}`);
	const own = steps.group?.own ?? [];
	const asks = steps.group?.asks ?? [];
	const askOf = (s: RunStep) => asks[own.indexOf(s)];
	/** Its answer kept it from running: it did nothing and never failed. */
	const refused = (s: RunStep) => {
		const ask = askOf(s);
		return !!ask && refusedVerb(ask.state) !== null;
	};
	const needs = own.some((s) => steps.open.has(s.n) || steps.highlight === s.n);
	// Once a link or a click on a step opened it, it stays open: the next step must not fold it away.
	const held = useRef(false);
	if (needs) held.current = true;
	const open = expanded || held.current;

	const waiting = asks.find((a) => a?.state === "waiting");
	// An open request stops the work: the line above it says what is done so far.
	const thinking = items.find((i) => i.kind === "thinking");
	const question =
		working && thinking?.kind === "thinking" ? thinking.question : undefined;
	const live = working && !waiting && !question;
	const running = working
		? own.filter((s) => s.ok === null && !s.unfinished && !refused(s))
		: [];
	const finished = own.filter((s) => !running.includes(s));
	const approved = asks.filter((a) => a?.state === "approved").length;
	const broken = own.filter((s) => s.ok === false && !refused(s));
	const calls = items.filter((i) => i.kind === "gateway");
	const failedCalls = calls.filter((c) => c.failed);
	const failed = broken.length + failedCalls.length;
	const lastBroken = broken.at(-1);
	const card = (s: RunStep, nested = true, item?: ToolsItem) => (
		<StepCard
			key={s.callId}
			nested={nested}
			rest={item && fullOf?.({ ...item, callIds: [s.callId] })}
			step={s}
			cwd={cwd}
			open={steps.open.has(s.n)}
			onToggle={() => steps.onToggle?.(s.n)}
			highlight={steps.highlight === s.n}
			flagged={steps.flagged.has(s.n)}
			onSeeFlag={steps.onSeeFlag}
			ask={askOf(s)}
			fileSha={steps.fileOf?.(s)?.sha}
			onOpenFile={steps.onOpenFile ? () => steps.onOpenFile?.(s) : undefined}
		/>
	);

	/** The opened list, in the order it happened. */
	const list = (nested: boolean): ReactNode => {
		const middle =
			own.length > FOLD_OVER ? own.slice(FOLD_KEEP, -FOLD_KEEP) : [];
		const hidden = new Set(
			unfolded ||
				middle.some((s) => steps.open.has(s.n) || steps.highlight === s.n)
				? []
				: middle.filter((s) => !steps.flagged.has(s.n) && !askOf(s)),
		);
		const holds = (i: TranscriptItem) =>
			i.kind === "tools" &&
			own.some((s) => hidden.has(s) && i.callIds.includes(s.callId));
		const lastHidden = items.findLastIndex(holds);
		let more = false;
		const rows: ReactNode[] = [];
		for (const [at, item] of items.entries()) {
			if (item.kind === "tools") {
				const mine = own.filter((s) => item.callIds.includes(s.callId));
				for (const s of mine) {
					if (!hidden.has(s)) rows.push(card(s, nested, item));
					else if (!more) {
						more = true;
						rows.push(
							<li key="more">
								<button
									type="button"
									onClick={() => setUnfolded(true)}
									className={cn(TOOL_LINE, "pl-[44px] text-text-3")}
									data-testid="steps-unfold"
								>
									{hidden.size} more
								</button>
							</li>,
						);
					}
				}
			} else if (more && at < lastHidden && item.kind === "thought") continue;
			else if (item.kind === "thought")
				rows.push(<ThoughtRow key={item.key} item={item} nested={nested} />);
			else if (item.kind === "gateway")
				rows.push(<GatewayRow key={item.key} item={item} nested={nested} />);
			else if (item.kind === "level")
				rows.push(
					<li
						key={item.key}
						className={cn("text-meta text-text-3", nested && "pl-[22px]")}
						data-testid="transcript-allowed"
					>
						{item.text}
					</li>,
				);
		}
		return rows;
	};

	const done = finished.filter((s) => !refused(s));
	const only = done.length === 1 && own.length === 1 ? done[0] : undefined;
	const onlyWords = only && stepWords(only, cwd);
	const words = only ? "" : workWords(done, cwd);
	// Stopped at a request with nothing done: that line says it, so this one keeps to the thinking.
	const paused =
		!!(waiting || question) && done.length === 0 && calls.length === 0;
	const summary = paused
		? ""
		: words ||
			// One step is said as itself, also beside the thinking that led to it.
			(onlyWords &&
				(onlyWords.verb
					? `${onlyWords.verb} ${onlyWords.text}`
					: onlyWords.text)) ||
			capital(sayDid(didOf(done))) ||
			segmentSummary(items, { running: live }) ||
			items
				.flatMap((i) => (i.kind === "tools" && i.summary ? [i.summary] : []))
				.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
				.join(", ") ||
			(calls.length > 0
				? `PrismaLens: ${plSummary(calls.map((c) => c.name))}`
				: "");

	// One thing done reads as itself: "Ran 1 command" would only hide it.
	const parts = items.filter(
		(i) => i.kind !== "ask" && i.kind !== "thinking",
	).length;
	const single =
		parts === 1 &&
		(own.length === 1 ||
			(own.length === 0 && !items.some((i) => i.kind === "tools")));
	if (!working && single)
		return (
			<li className={cn(tight && TIGHT)}>
				<ul
					className="m-0 flex list-none flex-col p-0"
					data-testid="transcript-tools"
				>
					{list(false)}
				</ul>
			</li>
		);

	const ctx = {
		commands: own.map((s) => shortPath(s.command, cwd)).join("\n"),
		onToggle: () => {
			held.current = false;
			setExpanded(!open);
		},
		facts: { is: { open } },
	};
	const thoughts = items.filter((i) => i.kind === "thought");
	const canOpen = own.length > 0 || thoughts.some((t) => t.text) || parts > 1;
	const thoughtFor = thoughts.reduce((n, t) => n + t.seconds, 0);

	const failMark = failed > 0 && (
		<FailMark
			n={failed}
			fixed={didOf(done)?.fixed}
			why={
				lastBroken
					? lastBroken.output
						? failLine(lastBroken.output)
						: null
					: failedCalls.at(-1)?.outcome
			}
			onOpen={
				lastBroken && steps.onToggle
					? () => {
							setExpanded(true);
							setUnfolded(true);
							if (!steps.open.has(lastBroken.n)) steps.onToggle?.(lastBroken.n);
							requestAnimationFrame(() =>
								document
									.getElementById(`step-${lastBroken.n}`)
									?.scrollIntoView({ block: "nearest" }),
							);
						}
					: failedCalls.length > 0
						? () => setExpanded(true)
						: undefined
			}
		/>
	);
	const approvedNote = approved > 0 && (
		<span
			className="shrink-0 text-meta text-text-3"
			data-testid="work-approved"
		>
			{own.length === 1 ? "You approved" : `You approved ${approved}`}
		</span>
	);
	// While it thinks or waits, the last thing it did keeps the line from saying nothing.
	const lastThing = items.findLast((i) => i.kind !== "thinking");
	const before =
		running.length > 0
			? null
			: lastThing?.kind === "thought" && lastThing.text
				? thoughtLine(lastThing.text)
				: null;
	const since =
		running.at(-1)?.at ??
		(thinking?.kind === "thinking" ? thinking.since : undefined);

	const header = (
		<Surface id="tool.group" ctx={ctx}>
			<li className="flex min-w-0 items-center gap-2">
				<button
					type="button"
					onClick={ctx.onToggle}
					disabled={!canOpen}
					className={cn(TOOL_LINE, "min-w-0 flex-1 max-md:min-h-11")}
					aria-expanded={open}
					data-testid={open ? "tools-collapse" : "tools-expand"}
				>
					{live && !open ? (
						<Ring className="size-3.5" />
					) : own.length === 0 && calls.length > 0 ? (
						<PlMark />
					) : (own.length === 0 || paused) && thoughts.length ? (
						<Brain
							aria-hidden
							className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
						/>
					) : (
						<SegmentIcon own={own} />
					)}
					{live && !open ? (
						<LiveWords
							running={running}
							thinking={thinking?.kind === "thinking" ? thinking : undefined}
							waitsOn={waitsOn}
							cwd={cwd}
						/>
					) : (
						<Text overflow="truncate">
							{summary ||
								(thoughtFor > 0
									? `Thought for ${formatElapsed(thoughtFor)}`
									: "Thought")}
						</Text>
					)}
					{live && !open && before && (
						<span
							className="min-w-0 truncate text-text-3"
							data-testid="work-for"
						>
							{before}
						</span>
					)}
					{!live && words && done.length > 1 && (
						<span className="shrink-0 text-meta text-text-3 tabular-nums">
							{done.length} steps
						</span>
					)}
					{canOpen && <ToolLineChevron open={open} />}
				</button>
				{approvedNote}
				{failMark}
				{live && !open && (
					<span className="flex shrink-0 items-center gap-2 text-meta text-text-3 tabular-nums">
						{done.length > 0 && (
							<span>
								{done.length} {done.length === 1 ? "step" : "steps"} done
							</span>
						)}
						{since && <Elapsed since={since} />}
					</span>
				)}
			</li>
		</Surface>
	);
	return (
		<li
			className={cn(tight && TIGHT)}
			data-testid="transcript-tools"
			data-folded={open ? undefined : ""}
			data-live={live ? "" : undefined}
		>
			<ul className="m-0 flex list-none flex-col p-0">
				{paused && !open && !thoughtFor && !thoughts.some((t) => t.text)
					? null
					: header}
				{open && list(true)}
				{waiting ? (
					<AskLine ask={waiting} />
				) : question ? (
					<QuestionLine askId={question.askId} />
				) : live &&
					open &&
					running.length === 0 &&
					thinking?.kind === "thinking" ? (
					<li className="flex h-7 items-center gap-2 text-body">
						<Ring className="size-3.5" />
						<ThinkingWord item={thinking} waitsOn={waitsOn} />
						<span className="flex-1" />
						<Elapsed since={thinking.since} />
					</li>
				) : null}
			</ul>
		</li>
	);
});

/** What runs now, in the present tense. */
function LiveWords({
	running,
	thinking,
	waitsOn,
	cwd,
}: {
	running: readonly RunStep[];
	thinking?: Extract<TranscriptItem, { kind: "thinking" }>;
	waitsOn: number;
	cwd?: string | null;
}) {
	const now = running.at(-1);
	if (!now)
		return thinking ? (
			<ThinkingWord item={thinking} waitsOn={waitsOn} />
		) : (
			<span className="shrink-0 text-text-1">Working</span>
		);
	const { verb, text, mono } = stepWords(now, cwd);
	return (
		<>
			{verb && <span className="shrink-0 text-text-1">{verb}</span>}
			<span
				className={cn(
					"min-w-0 truncate text-text-1",
					mono && "font-mono text-mono",
				)}
				data-testid="live-step"
			>
				{text}
			</span>
			{running.length > 1 && (
				<span className="shrink-0 text-text-3">
					and {running.length - 1} more
				</span>
			)}
		</>
	);
}
