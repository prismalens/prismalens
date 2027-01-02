// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext, ThreadState } from "@prismalens/wire";
import { prHostTerms } from "@prismalens/wire";
import { Eye, EyeOff, ListChecks, type LucideIcon, Unplug } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useAgentName } from "@/components/agent/agent-names";
import { KitPopover } from "@/components/kit/Popover";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { Press } from "@/components/shared/Press";
import { Count, Stay } from "@/components/shared/Stay";
import { agentFacts } from "@/lib/agent-facts";
import { useWatchPullRequest } from "@/lib/api/hooks/use-thread-pull-requests";
import { cn } from "@/lib/utils";
import { SMALL } from "../box/BoxRow";
import { PullIcon } from "../box/PullIcon";
import type { DetailsCtx } from "../panel/details.actions";
import { type PullRequestView, watching } from "../panel/PullRequests";
import { PlanSection } from "../panel/ThreadSections";
import { useAgentRequest } from "../send-turn";
import { toolsMissing } from "./tools-missing";

const CHIP =
	"floating pointer-events-auto flex h-6 min-w-0 items-center gap-1 rounded-full px-2 text-meta text-text-2 tabular-nums hover:bg-surface-3 touch:h-9";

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

/** What goes on beside the conversation, over the message box */
export function OverLine(p: OverLineProps) {
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 pr-4 pb-1.5 pl-(--lane-pl)">
			<div className="mx-auto flex w-full max-w-(--lane-w) justify-end gap-1.5">
				<span className="mr-auto flex min-w-0">
					<Stay show={!p.live && toolsMissing(p.toolConnections)}>
						<Tools agent={p.agent} />
					</Stay>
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

/** A chip has no folder or branch of its own; its menu reads only `over`. */
const NO_PLACE: Omit<DetailsCtx, "facts" | "over"> = {
	branch: null,
	host: "other",
	ask: () => {},
	openPr: () => {},
	openFolder: () => {},
	openTerminal: () => {},
};

/** One chip: its press opens all it stands for, and so does the first row of its menu. */
function Chip({
	id,
	is,
	icon: Icon,
	tint = "text-text-3",
	says,
	label,
	copy,
	unwatchAll,
	open,
	onOpenChange,
	children,
	className,
	content,
}: {
	id: "watches" | "plan";
	is: string;
	icon: LucideIcon;
	tint?: string;
	/** The chip in words. */
	says: string;
	/** The pop-up's name. */
	label: string;
	/** What its menu copies. */
	copy?: string;
	unwatchAll?: () => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** What the chip shows beside its icon. */
	children: ReactNode;
	className?: string;
	/** What it opens. */
	content: ReactNode;
}) {
	return (
		<Surface
			id="thread.over"
			ctx={{
				...NO_PLACE,
				over: {
					show: () => onOpenChange(true),
					...(copy !== undefined && { copy }),
					...(unwatchAll && { unwatchAll }),
				},
				facts: { is: { [id]: true, copies: copy !== undefined } },
			}}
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
						<Press
							aria-label={says}
							className={cn(CHIP, className)}
							data-testid={`over-${id}`}
							data-part={id}
							data-is={is}
						>
							<Icon aria-hidden className={cn("size-3.5 shrink-0", tint)} />
							{children}
						</Press>
					}
				>
					{content}
				</KitPopover>
			</span>
		</Surface>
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
				unwatchAll={() => {
					for (const x of watched) watch.set(x.id, false);
				}}
				open={open}
				onOpenChange={setOpen}
				content={
					<ul className="m-0 flex list-none flex-col p-1.5">
						{prs.map((x) => (
							<li key={x.id} className="flex min-w-0 items-center gap-1">
								<Press
									onClick={() => {
										setOpen(false);
										onOpenPr(x.id);
									}}
									className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left text-body text-text-2 hover:bg-row-hover focus-visible:ring-inset touch:h-11"
								>
									<PullIcon pr={x} />
									<span className="shrink-0 tabular-nums">
										{prHostTerms(x.host).numberPrefix}
										{x.number}
									</span>
									<Text overflow="truncate">{x.title ?? ""}</Text>
								</Press>
								<Press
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
								</Press>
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
			copy={plan
				.map((e) => `- [${e.status === "completed" ? "x" : " "}] ${e.content}`)
				.join("\n")}
			open={open}
			onOpenChange={setOpen}
			content={
				<div className="max-h-96 overflow-y-auto py-2 text-body">
					<PlanSection plan={plan} />
				</div>
			}
		>
			<span aria-hidden>
				<Count>{`${done}/${plan.length}`}</Count>
			</span>
		</Chip>
	);
}

/** Shown at rest only: a turn that runs is already starting them, and says at its end if it failed. */
function Tools({ agent }: { agent: string | null | undefined }) {
	const ask = useAgentRequest();
	const [sending, setSending] = useState(false);
	const agentName = useAgentName();
	const name = agent ? agentName(agent) : "the agent";
	return (
		<Hint
			label={`None of PrismaLens's tools reached ${name} in its last turn`}
			meta="Reconnect starts a turn, which connects them again"
			side="top"
		>
			<Press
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
				</span>{" "}
				<span className="font-medium text-accent">Reconnect</span>
			</Press>
		</Hint>
	);
}
