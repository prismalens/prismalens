// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AgentLimits,
	type ThreadRow,
	type UsageLimits,
	type UsageWindow,
	usageWindowState,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { fact } from "@/components/kit/fact";
import { markLook } from "@/components/kit/marks";
import { Time } from "@/components/kit/Time";
import { Hint } from "@/components/shared/Hint";
import { Empty } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { agentFacts } from "@/lib/agent-facts";
import {
	useLimitReadsOnOpen,
	useUsageLimits,
} from "@/lib/api/hooks/use-usage-orpc";
import { formatClock } from "@/lib/format-time";
import { cn } from "@/lib/utils";
import {
	agentGap,
	agentName,
	formatResetAt,
	formatUntil,
	paceElapsed,
	runOut,
	warnHint,
	warnWindow,
	windowLabel,
} from "./usage-math";

/**
 * The composer footer's warning before a turn (#1101): a small ring, amber at
 * 90% and red when full, by the same rule as the Limited stop. Nothing while
 * every window has room, or for an agent that reports none.
 */
export function ComposerUsageRing({ agent }: { agent: string | undefined }) {
	const limits = useUsageLimits(!!agent).data;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 60_000);
		return () => clearInterval(t);
	}, []);
	const windows = limits?.agents.find((a) => a.agent === agent)?.windows ?? [];
	const w = warnWindow(windows, now);
	if (!w) return null;
	return <UsageWarnRing w={w} now={now} />;
}

/** The ring itself: used share in the state's tone, the state's icon inside, the reset in its hint. */
export function UsageWarnRing({
	w,
	now,
}: {
	w: Pick<
		UsageWindow,
		"usedPercent" | "status" | "window" | "type" | "resetsAt"
	>;
	now: number;
}) {
	const state = usageWindowState(w);
	const look = markLook("usage", state);
	const Icon = look.icon;
	const hint = warnHint(w, now);
	const used = Math.min(w.usedPercent ?? 100, 100);
	return (
		<Hint label={hint} side="top">
			<span
				role="img"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the hint is the reset time, so a keyboard must reach it.
				tabIndex={0}
				aria-label={`${look.label}: ${hint}`}
				className={cn(
					"relative inline-flex size-7 shrink-0 items-center justify-center rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent",
					look.className,
				)}
				data-testid="composer-usage-ring"
				data-state={state}
			>
				<svg viewBox="0 0 20 20" aria-hidden className="absolute size-5">
					<circle
						cx="10"
						cy="10"
						r="8"
						fill="none"
						stroke="currentColor"
						strokeOpacity="0.2"
						strokeWidth="2"
					/>
					<circle
						cx="10"
						cy="10"
						r="8"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeLinecap="round"
						strokeDasharray={`${(used / 100) * SMALL_C} ${SMALL_C}`}
						transform="rotate(-90 10 10)"
					/>
				</svg>
				<Icon aria-hidden className="size-2.5 stroke-[2.25]" />
			</span>
		</Hint>
	);
}

const SMALL_C = 2 * Math.PI * 8;

const STATE_WORD = {
	room: null,
	near: "Near the limit",
	full: "Limit reached",
	unknown: "Not reported",
} as const;

/** A window's forecast in words, from its average rate so far (`runOut`). */
function forecastText(w: UsageWindow, now: number): string | null {
	const r = runOut(w.usedPercent, w.window, w.resetsAt, now);
	if (!r) return null;
	if (r.kind === "lasts") return "Lasts to the reset";
	return `Runs out in ${formatUntil(new Date(now + r.inMs).toISOString(), now)}`;
}

/**
 * One window as a meter: share used in the agent's colour over a hatched
 * track, a tick at the share of the window elapsed, the reset beside it.
 */
function WindowMeter({
	w,
	now,
	tint,
}: {
	w: UsageWindow;
	now: number;
	tint: string;
}) {
	const state = usageWindowState(w);
	const look = markLook("usage", state);
	const Icon = look.icon;
	const used = w.usedPercent === null ? null : Math.round(w.usedPercent);
	const elapsed = paceElapsed(w.window, w.resetsAt, now);
	const forecast = forecastText(w, now);
	const name = windowLabel(w);
	const word = STATE_WORD[state];
	const tick =
		elapsed === null
			? null
			: `${Math.round(elapsed * 100)}% of the window has passed`;
	const pace =
		tick && forecast ? `${tick}. Forecast from its average so far.` : tick;
	const [told, setTold] = useState(false);
	const bar =
		"relative block h-5 w-full rounded-control bg-[repeating-linear-gradient(135deg,var(--hairline)_0_2px,transparent_2px_7px)]";
	const reads = `${name}: ${used === null ? "not reported" : `${used}% used`}${tick ? `, ${tick}` : ""}`;
	const fill = used !== null && used > 0 && (
		<span
			className="absolute inset-y-0 left-0 rounded-control"
			style={{ width: `${Math.min(used, 100)}%`, background: tint }}
			data-testid="usage-meter-fill"
		/>
	);
	return (
		<div
			className="grid min-w-0 grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-control px-1.5 py-2 max-sm:grid-cols-[minmax(0,1fr)_auto]"
			data-testid="usage-window"
			data-state={state}
		>
			<div className="flex min-w-0 flex-col">
				<span
					className="truncate text-body text-text-1"
					data-testid="usage-window-name"
				>
					{name}
				</span>
				<span className="flex items-baseline gap-1">
					{used !== null && (
						<span
							className="text-[22px] leading-tight font-semibold text-text-1 tabular-nums"
							data-testid="usage-window-used"
						>
							{used}%
						</span>
					)}
					{used !== null && <span className="text-meta text-text-2">used</span>}
				</span>
				{word && (
					<span
						className={cn(
							"inline-flex items-center gap-1 text-meta font-medium",
							look.className,
						)}
						data-testid="usage-window-state"
					>
						<Icon aria-hidden className="size-3.5" />
						{word}
					</span>
				)}
			</div>
			<div className="min-w-0 max-sm:col-span-2 max-sm:row-start-2">
				{tick === null || elapsed === null ? (
					<div role="img" aria-label={reads} className={bar}>
						{fill}
					</div>
				) : (
					// A press writes the words under the bar: a touch screen shows no hint.
					<Hint label={pace ?? tick} side="top" when={!told}>
						<button
							type="button"
							aria-label={reads}
							aria-expanded={told}
							onClick={() => setTold((was) => !was)}
							// Touch makes a button 36 px tall; the bar inside keeps its height, and the row its own.
							className="group flex w-full items-center outline-none max-md:-my-2"
							data-testid="usage-meter"
						>
							<span
								className={cn(
									bar,
									"group-focus-visible:ring-2 group-focus-visible:ring-accent group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-surface-1",
								)}
							>
								{fill}
								<span
									className="absolute -inset-y-1 w-0.5 rounded-full bg-text-1 shadow-[0_0_0_2px_var(--surface-1)]"
									style={{ left: `${elapsed * 100}%` }}
									data-testid="usage-pace-tick"
								/>
							</span>
						</button>
					</Hint>
				)}
				{told && tick && (
					<p
						className="m-0 mt-1 text-meta text-text-2"
						data-testid="usage-window-pace"
					>
						{pace}
					</p>
				)}
				{forecast && (
					<p
						className="m-0 mt-1 text-meta text-text-2"
						data-testid="usage-window-forecast"
					>
						{forecast}
					</p>
				)}
			</div>
			{w.resetsAt && (
				<div className="text-right text-meta text-text-2 max-sm:col-start-2 max-sm:row-start-1">
					<span className="block">Resets in</span>
					<span
						className="block text-body font-semibold text-text-1 tabular-nums"
						data-testid="usage-reset"
					>
						{formatUntil(w.resetsAt, now)}
					</span>
					<span className="block tabular-nums">
						{formatResetAt(w.resetsAt, now)}
					</span>
				</div>
			)}
		</div>
	);
}

/** An agent's missing usage data beside a muted mark (sheet §7). */
export function AgentGap({
	agent,
	silent,
	text,
}: {
	agent: string;
	silent?: boolean;
	/** The page's own words for what is missing, in place of the agent's general gap. */
	text?: string;
}) {
	const gap = text ?? (silent ? "Nothing reported" : agentGap(agent));
	if (!gap) return null;
	const look = markLook("usage", "unreported");
	const Icon = look.icon;
	return (
		<span
			className="inline-flex min-w-0 items-center gap-1.5 text-meta text-text-3"
			data-testid="usage-gap"
			data-agent={agent}
		>
			<Icon aria-hidden className={cn("size-3.5 shrink-0", look.className)} />
			<span className="wrap-anywhere">{gap}</span>
		</span>
	);
}

/** A thread held by its agent's limit: Limited with when it goes on, or Blocked with no timer. */
export type WaitingThread = Pick<
	ThreadRow,
	"id" | "title" | "harness" | "limit"
>;

/** The threads one agent's limit holds now, each a link with when it goes on (#1101 cat 17). */
function WaitingThreads({
	threads,
	now,
}: {
	threads: readonly WaitingThread[];
	now: number;
}) {
	return (
		<ul className="m-0 grid list-none gap-0.5 p-0" data-testid="usage-waiting">
			{threads.map((t) => {
				const at = t.limit?.resetsAt ?? t.limit?.nextAttemptAt ?? null;
				const look = markLook("usage", at ? "full" : "unreported");
				const Icon = look.icon;
				return (
					<li key={t.id}>
						<Link
							to="/threads/$id"
							params={{ id: t.id }}
							className="flex min-h-9 min-w-0 items-center gap-2 rounded-control px-1.5 text-body outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
							data-testid="usage-waiting-thread"
						>
							<Icon
								aria-hidden
								className={cn("size-3.5 shrink-0", look.className)}
							/>
							<span className="min-w-0 flex-1 truncate text-text-1">
								{t.title ?? "Thread"}
							</span>
							<Hint
								label={
									at
										? `Goes on at ${formatResetAt(at, now)}`
										: "Waits for you: no timer"
								}
							>
								<span className="shrink-0 text-meta text-text-2 tabular-nums">
									{at
										? `${formatClock(at)} · in ${formatUntil(at, now)}`
										: "Blocked"}
								</span>
							</Hint>
						</Link>
					</li>
				);
			})}
		</ul>
	);
}

/** Why an agent's row has no window. */
function emptyText(a: AgentLimits): string {
	if (a.empty === "api-key")
		return "Doesn't report limits: signed in with an API key";
	return a.empty === "no-run-yet" ? "Shows after a run" : "Not reported";
}

/** When the shown limit read ran, and a failed try after it (#1180). */
function CheckedTime({ a, now }: { a: AgentLimits; now: number }) {
	return (
		<span className="inline-flex flex-wrap gap-x-2 text-meta text-text-3">
			{a.checkedAt && (
				<Time
					at={a.checkedAt}
					now={now}
					prefix="Checked"
					past
					ago
					testId={`limits-checked-${a.agent}`}
				/>
			)}
			{a.triedAt && (
				<Time
					at={a.triedAt}
					now={now}
					prefix="Last try failed"
					past
					ago
					testId={`limits-tried-${a.agent}`}
				/>
			)}
		</span>
	);
}

/** The agent's identity colour from its registry brand; grey for one without. */
function agentTint(agent: string): string {
	const brand = agentFacts(agent)?.brand;
	return brand ? `var(--brand-${brand}, var(--text-2))` : "var(--text-2)";
}

function AgentWindows({ a, now }: { a: AgentLimits; now: number }) {
	const tint = agentTint(a.agent);
	return (
		<div className="grid min-w-0 gap-1">
			{a.windows.map((w) => (
				<WindowMeter
					key={w.key ?? `${w.type ?? ""}:${w.window ?? ""}`}
					w={w}
					now={now}
					tint={tint}
				/>
			))}
		</div>
	);
}

type LimitsPanelProps = {
	limits: UsageLimits;
	now: number;
	/** Threads that wait on a limit now, from the thread list's feed. */
	waiting?: readonly WaitingThread[];
	/** Read limits on open where the newest read is old, and on Refresh (#1180); off in the gallery. */
	readOnOpen?: boolean;
	/** Without `readOnOpen`: a Refresh per agent that reads before a run, and those reading now. */
	onRefresh?: (agent: string) => void;
	reading?: readonly string[];
};

/** Each agent's usage windows as it last reported them; `now` is passed so fixtures hold still. */
export function UsageLimitsPanel({
	readOnOpen = false,
	...props
}: LimitsPanelProps) {
	return readOnOpen ? <ReadingPanel {...props} /> : <ShownPanel {...props} />;
}

function ReadingPanel(props: Omit<LimitsPanelProps, "readOnOpen">) {
	const { refresh, reading } = useLimitReadsOnOpen(props.limits);
	return <ShownPanel {...props} onRefresh={refresh} reading={reading} />;
}

function RefreshLimits({
	agent,
	reading,
	onRefresh,
	className,
}: {
	className?: string;
	agent: string;
	reading: boolean;
	onRefresh: (agent: string) => void;
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			disabled={reading}
			onClick={() => onRefresh(agent)}
			className={className}
			aria-live="polite"
			data-testid={`limits-refresh-${agent}`}
		>
			<RotateCw
				aria-hidden
				className={cn("size-3.5", reading && "motion-safe:animate-spin")}
			/>
			<span className="max-sm:sr-only">{reading ? "Reading…" : "Refresh"}</span>
		</Button>
	);
}

function ShownPanel({
	limits,
	now,
	waiting = [],
	onRefresh,
	reading = [],
}: Omit<LimitsPanelProps, "readOnOpen">) {
	if (limits.agents.length === 0) return <Empty text="No agent installed" />;
	return (
		<div className="grid min-w-0 gap-4" data-testid="usage-limits">
			{limits.agents.map((a) => {
				const name = agentName(a.agent);
				const held = waiting.filter((t) => t.harness === a.agent);
				const latest = a.windows.reduce<string | null>(
					(max, w) => (max === null || w.at > max ? w.at : max),
					null,
				);
				return (
					<section
						key={a.agent}
						className="grid min-w-0 max-w-3xl gap-1"
						aria-label={name}
						data-testid="usage-agent"
					>
						<div className="flex min-w-0 items-start gap-2">
							<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
								<AgentMark id={a.agent} className="size-4" />
								<h3
									className="flex min-h-6 items-center text-body font-medium text-text-1 max-md:min-h-9"
									{...fact("agent")}
								>
									{name}
								</h3>
								{a.checkedAt
									? null
									: latest && (
											<Hint label={`Reported ${formatClock(latest)}`}>
												<span className="text-meta text-text-3 tabular-nums">
													{formatClock(latest)}
												</span>
											</Hint>
										)}
								<CheckedTime a={a} now={now} />
								{a.windows.length === 0 && (
									<span
										className="inline-flex min-w-0"
										data-testid={`limits-empty-${a.agent}`}
									>
										<AgentGap agent={a.agent} text={emptyText(a)} />
									</span>
								)}
							</div>
							{onRefresh && agentFacts(a.agent)?.limitsBeforeRun && (
								<RefreshLimits
									// Its words, or its icon alone on a phone, end where the rows below do.
									className="-mr-0.5 shrink-0 max-sm:mr-0 max-sm:justify-end max-sm:px-1.5"
									agent={a.agent}
									reading={reading.includes(a.agent)}
									onRefresh={onRefresh}
								/>
							)}
						</div>
						{a.windows.length > 0 && <AgentWindows a={a} now={now} />}
						{held.length > 0 && <WaitingThreads threads={held} now={now} />}
					</section>
				);
			})}
		</div>
	);
}

/** AgentDetail's limits row: this agent's windows and Checked time, read again on open (#1180). */
export function AgentLimitsRow({ agent }: { agent: string }) {
	const facts = agentFacts(agent);
	const shows = !!(facts?.limitsBeforeRun || facts?.reportsLimits);
	const limits = useUsageLimits(shows).data;
	const a = limits?.agents.find((x) => x.agent === agent);
	const own = a ? { agents: [a] } : undefined;
	useLimitReadsOnOpen(own);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(t);
	}, []);
	if (!shows || !a) return null;
	return (
		<div className="grid min-w-0 max-w-3xl gap-1" data-testid="agent-limits">
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
				<CheckedTime a={a} now={now} />
				{a.windows.length === 0 && (
					<AgentGap agent={a.agent} text={emptyText(a)} />
				)}
			</div>
			{a.windows.length > 0 && <AgentWindows a={a} now={now} />}
		</div>
	);
}
