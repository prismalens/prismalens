// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	RunningCommand,
	ThreadContext,
	ThreadState,
} from "@prismalens/contracts";
import { prHostTerms } from "@prismalens/contracts";
import {
	Copy,
	Eye,
	EyeOff,
	ListChecks,
	type LucideIcon,
	SquareTerminal,
	Unplug,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { ContextMenu, type MenuEntry } from "@/components/kit/Menu";
import { KitPopover } from "@/components/kit/Popover";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { Problem } from "@/components/shared/State";
import { Count, Stay } from "@/components/shared/Stay";
import { useNow } from "@/hooks/use-now";
import { agentFacts } from "@/lib/agent-facts";
import { useThreadCommands } from "@/lib/api/hooks/use-scheduled-orpc";
import { useWatchPullRequest } from "@/lib/api/hooks/use-thread-pull-requests";
import { copyText } from "@/lib/clipboard";
import { lazyPart } from "@/lib/lazy";
import { ageWord } from "@/lib/thread-status";
import { cn } from "@/lib/utils";
import { BoxAct, SMALL } from "../box/BoxRow";
import { PullIcon } from "../box/PullIcon";
import { type PullRequestView, watching } from "../panel/PullRequests";
import { PlanSection } from "../panel/ThreadSections";
import { useAgentRequest } from "../send-turn";
import { toolsMissing } from "./tools-missing";

// Nothing stands in while its code loads: a line here would push what is drawn.
const Confirm = lazyPart(() =>
	import("@/components/shared/Confirm").then((m) => m.Confirm),
);

/** Room the conversation always keeps at its lower edge for the line, so it covers nothing at rest. */
export const OVER_ROOM = "[--over-h:2.25rem] touch:[--over-h:3rem]";

const CHIP =
	"floating pointer-events-auto flex h-6 min-w-0 items-center gap-1 rounded-full px-2 text-meta text-text-2 tabular-nums outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent touch:h-9";

const RECONNECT =
	"PrismaLens's tools did not connect in your last turn. Check that you can use them now, then carry on.";

type Pull = PullRequestView;

export interface OverLineProps {
	threadId: string;
	live: boolean;
	agent: string | null | undefined;
	plan: ThreadContext["plan"] | undefined;
	pulls: readonly Pull[] | undefined;
	toolConnections: ThreadState["toolConnections"];
	onOpenPr: (prId: string) => void;
}

/** What goes on beside the conversation, over the message box; `over.surface.ts` answers each part. */
export function OverLine(p: OverLineProps) {
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 pr-4 pb-1.5 pl-(--lane-pl)">
			<div className="mx-auto flex w-full max-w-(--lane-w) justify-end gap-1.5">
				<span className="mr-auto flex min-w-0">
					<Stay show={!p.live && toolsMissing(p.toolConnections)}>
						<Tools agent={p.agent} />
					</Stay>
				</span>
				<span className="flex w-44 min-w-0 justify-end @max-[36rem]:w-13">
					<Commands threadId={p.threadId} />
				</span>
				<span className="flex w-11 shrink-0 justify-end touch:w-12">
					<Watches {...p} />
				</span>
				<span className="flex w-13 shrink-0 justify-end touch:w-14">
					<Stay show={!!p.plan?.length}>
						{!!p.plan?.length && <Plan plan={p.plan} />}
					</Stay>
				</span>
			</div>
		</div>
	);
}

/** One chip: its press opens all it stands for, and so does the first word of its menu. */
function Chip({
	id,
	is,
	icon: Icon,
	tint = "text-text-3",
	says,
	label,
	show,
	entries,
	open,
	onOpenChange,
	children,
	className,
	content,
}: {
	id: string;
	is: string;
	icon: LucideIcon;
	tint?: string;
	/** The chip in words. */
	says: string;
	/** The pop-up's name. */
	label: string;
	show: string;
	entries: MenuEntry[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** What the chip shows beside its icon. */
	children: ReactNode;
	className?: string;
	/** What it opens. */
	content: ReactNode;
}) {
	return (
		<ContextMenu
			label={label}
			entries={[
				{
					id: "over-show",
					label: show,
					icon: Icon,
					onSelect: () => onOpenChange(true),
				},
				...entries,
			]}
		>
			<span className={cn("flex min-w-0", className)}>
				<KitPopover
					family="card"
					side="top"
					align="end"
					label={label}
					open={open}
					onOpenChange={onOpenChange}
					trigger={
						<button
							type="button"
							aria-label={says}
							className={cn(CHIP, className)}
							data-testid={`over-${id}`}
							data-part={id}
							data-is={is}
						>
							<Icon aria-hidden className={cn("size-3.5 shrink-0", tint)} />
							{children}
						</button>
					}
				>
					{content}
				</KitPopover>
			</span>
		</ContextMenu>
	);
}

function Commands({ threadId }: { threadId: string }) {
	const { list, stop } = useThreadCommands(threadId);
	const now = useNow(30_000) ?? Date.now();
	const [open, setOpen] = useState(false);
	const [asking, setAsking] = useState<RunningCommand | null>(null);
	const all = [...(list.data?.commands ?? [])].reverse();
	const newest = all[0];
	const unread = list.isError && !list.data;
	return (
		<>
			{unread ? (
				<Chip
					id="commands"
					is="unread"
					icon={SquareTerminal}
					says="Running commands didn't load"
					label="Running commands"
					show="Show commands"
					entries={[]}
					open={open}
					onOpenChange={setOpen}
					content={
						<div className="p-3">
							<Problem
								text="Running commands didn't load"
								onRetry={() => void list.refetch()}
							/>
						</div>
					}
				>
					<span aria-hidden>?</span>
				</Chip>
			) : (
				<Stay show={!!newest} className="w-full justify-end">
					{newest && (
						<Chip
							id="commands"
							is={all.length > 1 ? "several" : "one"}
							icon={SquareTerminal}
							says={`${all.length} running ${all.length === 1 ? "command" : "commands"}. Newest: ${newest.command}`}
							label="Running commands"
							show="Show commands"
							entries={[
								{
									id: "over-copy",
									label: "Copy the newest",
									icon: Copy,
									onSelect: () => void copyText(newest.command),
								},
							]}
							open={open}
							onOpenChange={setOpen}
							className="w-full"
							content={
								<ul className="m-0 flex max-h-96 list-none flex-col gap-3 overflow-y-auto p-3">
									{all.map((c) => (
										<li key={c.id} className="flex min-w-0 flex-col gap-1">
											<span className="flex items-start gap-2">
												<code className="min-w-0 flex-1 font-mono text-mono wrap-anywhere text-text-1">
													{c.command}
												</code>
												<span className="text-meta text-text-3 tabular-nums">
													{ageWord(Date.parse(c.startedAt), now)}
												</span>
												<span className="-my-0.5">
													<BoxAct
														label="Stop"
														hint="Stop this command and everything it started"
														tone="danger"
														testId="over-command-stop"
														onSelect={() => {
															setOpen(false);
															setAsking(c);
														}}
													/>
												</span>
											</span>
											<Text overflow="wrap" className="text-body text-text-2">
												{c.reason}
											</Text>
										</li>
									))}
								</ul>
							}
						>
							<span className="min-w-0 flex-1 truncate text-left font-mono text-mono @max-[36rem]:hidden">
								{newest.command}
							</span>
							{all.length > 1 && (
								<span className="shrink-0 text-text-3 @max-[36rem]:hidden">
									+{all.length - 1}
								</span>
							)}
							<span className="hidden @max-[36rem]:inline">{all.length}</span>
						</Chip>
					)}
				</Stay>
			)}
			{asking && (
				<Confirm
					open
					onOpenChange={(o) => !o && setAsking(null)}
					title="Stop this command?"
					description={
						<>
							<code className="my-2 block max-h-24 overflow-y-auto font-mono text-mono wrap-anywhere text-text-1">
								{asking.command}
							</code>
							It and everything it started end now. The thread stays as it is.
						</>
					}
					confirmLabel="Stop command"
					onConfirm={() => stop(asking.id)}
				/>
			)}
		</>
	);
}

function Watches({ threadId, pulls, onOpenPr }: OverLineProps) {
	const watch = useWatchPullRequest(threadId);
	const [open, setOpen] = useState(false);
	const prs = (pulls ?? []).filter(
		(x) => x.state === "open" || x.state === "draft",
	);
	const on = (x: Pull) => watch.wants(x.id) ?? !!(x.watch && watching(x.watch));
	const watched = prs.filter(on);
	// Open, it stays while the last eye is switched off, so the same press can switch it on again.
	return (
		<Stay show={watched.length > 0 || open}>
			<Chip
				id="watches"
				is="some"
				icon={Eye}
				tint="text-accent"
				says={`${watched.length} watched. This thread may start again by itself`}
				label="Watched pull requests"
				show="Show watches"
				entries={[
					{
						id: "over-unwatch",
						label: "Stop watching all",
						icon: EyeOff,
						onSelect: () => {
							for (const x of watched) watch.set(x.id, false);
						},
					},
				]}
				open={open}
				onOpenChange={setOpen}
				content={
					<ul className="m-0 flex list-none flex-col p-1.5">
						{prs.map((x) => (
							<li key={x.id} className="flex min-w-0 items-center gap-1">
								<button
									type="button"
									onClick={() => {
										setOpen(false);
										onOpenPr(x.id);
									}}
									className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left text-body text-text-2 outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset touch:h-11"
								>
									<PullIcon pr={x} />
									<span className="shrink-0 tabular-nums">
										{prHostTerms(x.host).numberPrefix}
										{x.number}
									</span>
									<Text overflow="truncate">{x.title ?? ""}</Text>
								</button>
								<button
									type="button"
									aria-pressed={on(x)}
									aria-label={`Watch ${prHostTerms(x.host).numberPrefix}${x.number}`}
									onClick={() => watch.set(x.id, !on(x))}
									data-testid="over-watch"
									className={cn(
										SMALL,
										"w-7 touch:w-11",
										on(x) ? "text-accent" : "text-text-3",
									)}
								>
									{on(x) ? (
										<Eye aria-hidden className="size-3.5" />
									) : (
										<EyeOff aria-hidden className="size-3.5" />
									)}
								</button>
							</li>
						))}
					</ul>
				}
			>
				<Count>{String(watched.length)}</Count>
			</Chip>
		</Stay>
	);
}

function Plan({ plan }: { plan: NonNullable<ThreadContext["plan"]> }) {
	const [open, setOpen] = useState(false);
	const done = plan.filter((e) => e.status === "completed").length;
	return (
		<Chip
			id="plan"
			is="some"
			icon={ListChecks}
			says={`Plan, ${done} of ${plan.length} done`}
			label="Plan"
			show="Show plan"
			entries={[
				{
					id: "over-copy-plan",
					label: "Copy plan",
					icon: Copy,
					onSelect: () =>
						void copyText(
							plan
								.map(
									(e) =>
										`- [${e.status === "completed" ? "x" : " "}] ${e.content}`,
								)
								.join("\n"),
						),
				},
			]}
			open={open}
			onOpenChange={setOpen}
			content={
				<div className="max-h-96 overflow-y-auto py-2 text-body">
					<PlanSection plan={plan} />
				</div>
			}
		>
			<Count>{`${done}/${plan.length}`}</Count>
		</Chip>
	);
}

/** Shown at rest only: a turn that runs is already starting them, and says at its end if it failed. */
function Tools({ agent }: { agent: string | null | undefined }) {
	const ask = useAgentRequest();
	const [sending, setSending] = useState(false);
	const name = agentFacts(agent ?? "")?.label ?? "the agent";
	return (
		<Hint
			label={`None of PrismaLens's tools reached ${name} in its last turn`}
			meta="Reconnect starts a turn, which connects them again"
			side="top"
		>
			<button
				type="button"
				aria-label="Tools not connected. Reconnect"
				aria-disabled={sending || undefined}
				onClick={() => {
					if (sending) return;
					setSending(true);
					void Promise.resolve(ask(RECONNECT)).finally(() => setSending(false));
				}}
				className={cn(CHIP, "aria-disabled:opacity-60")}
				data-testid="over-tools"
				data-part="tools"
				data-is="missing"
			>
				<Unplug aria-hidden className="size-3.5 shrink-0 text-warn" />
				<span className="truncate @max-[36rem]:hidden">
					Tools not connected
				</span>
				<span className="font-medium text-accent">Reconnect</span>
			</button>
		</Hint>
	);
}
