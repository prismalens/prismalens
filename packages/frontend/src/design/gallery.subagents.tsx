// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentState, SubagentSummary } from "@prismalens/contracts";
import { ArrowLeft, ArrowUpRight, ChevronRight, ListTree } from "lucide-react";
import { AgentMark } from "@/components/agent/AgentMark";
import { useState } from "react";
import { Status } from "@/components/kit/Status";
import {
	DetailsStarted,
	type StartedItem,
	StartedRow,
	startedItems,
} from "@/components/thread/panel/DetailsStarted";
import {
	type Band,
	railIndent,
	type TreeRow,
	treeRows,
} from "@/lib/family-tree";
import { cn } from "@/lib/utils";
import type { GallerySection } from "./gallery";

const at = (min: number) =>
	new Date(Date.parse("2026-11-12T12:00:00Z") + min * 60_000).toISOString();
const agent = (
	sessionId: string,
	parentSessionId: string | null,
	title: string,
	state: SubagentState,
	start: number,
): SubagentSummary => ({
	sessionId,
	parentSessionId,
	title,
	state,
	startedAt: at(start),
	endedAt: state === "running" ? null : at(start + 3),
});

const PAST = ["Read the schema", "Compare two parsers", "Check the open issues"];
/** One long-lived thread: 55 sub-agents, live and failed ones to depth 3. */
const AGENTS: SubagentSummary[] = [
	...Array.from({ length: 47 }, (_, i) =>
		agent(
			`p${i}`,
			i % 4 === 0 ? null : `p${i - (i % 4)}`,
			`${PAST[i % 3]}, part ${i + 1}`,
			i === 18 ? "cancelled" : "completed",
			i * 3,
		),
	),
	agent("a", null, "Map the export code", "running", 170),
	agent("a1", "a", "Trace the CSV path", "running", 172),
	agent("a1a", "a1", "Read the quoting rules", "failed", 174),
	agent("a2", "a", "List the callers", "completed", 173),
	agent("b", null, "Survey CSV libraries", "completed", 171),
	agent("b1", "b", "Read three changelogs", "completed", 173),
	agent("c", null, "Draft the benchmark", "running", 180),
	agent("c1", "c", "Generate a million rows", "running", 182),
];
const PARENT = new Map(AGENTS.map((a) => [a.sessionId, a.parentSessionId]));
const ITEMS = startedItems([], AGENTS, "claude-code");
const NEWEST = [...ITEMS].sort((a, b) =>
	(b.startedAt ?? "").localeCompare(a.startedAt ?? ""),
);
const bandOf = (i: StartedItem): Band =>
	i.band === "failed" ? "failed" : i.band === "running" ? "working" : "rest";
const tree = (items: readonly StartedItem[], open: ReadonlySet<string>) =>
	treeRows(
		items,
		(i) => i.id,
		(i) => PARENT.get(i.id) ?? null,
		bandOf,
		(id) => open.has(id),
	);
const NONE: ReadonlySet<string> = new Set();
const noop = () => undefined;
const BELOW = { needs: "question", failed: "failed", unread: "done", working: "working" } as const;

/** The state under a closed row, at its end, apart from the row's own. */
function Below({ row }: { row: TreeRow<StartedItem> }) {
	if (row.open || !row.worstBelow) return null;
	return (
		<span
			className="flex shrink-0 items-center text-text-3"
			role="img"
			aria-label={`Under it: ${row.worstBelow}`}
		>
			<ListTree aria-hidden className="size-3" />
			<Status kind={BELOW[row.worstBelow]} showWord={false} fact={null} />
		</span>
	);
}

function Box({ mark }: { mark: boolean }) {
	const [all, setAll] = useState(false);
	const direct = tree(ITEMS, NONE);
	const live = direct.filter((r) => r.item.band !== "finished" || r.worstBelow);
	const past = direct.length - live.length;
	return (
		<div className="flex flex-col">
			{(all ? direct : live).map((r) => (
				<div key={r.id} className="flex items-center">
					<div className="min-w-0 flex-1">
						<StartedRow item={r.item} onOpenSubagent={noop} />
					</div>
					{mark && <Below row={r} />}
				</div>
			))}
			<button
				type="button"
				className="flex h-7 items-center gap-2 rounded-control px-2 text-left text-meta text-text-2 hover:bg-surface-3"
				onClick={() => !mark && setAll((a) => !a)}
			>
				{mark ? (
					<ListTree aria-hidden className="size-3.5" />
				) : (
					<ChevronRight aria-hidden className="size-3.5" />
				)}
				{mark ? `All sub-agents ${AGENTS.length}` : `Finished ${past}`}
			</button>
		</div>
	);
}

function Tab({ nested }: { nested: boolean }) {
	const [open, setOpen] = useState<ReadonlySet<string>>(
		() =>
			new Set(
				tree(NEWEST, new Set(PARENT.keys()))
					.filter((r) => r.worstBelow)
					.map((r) => r.id),
			),
	);
	const flip = (id: string) =>
		setOpen((o) => {
			const next = new Set(o);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const depth = new Map(
		tree(NEWEST, new Set(PARENT.keys())).map((r) => [r.id, r]),
	);
	const rows = nested
		? tree(NEWEST, open)
		: NEWEST.flatMap((i) => depth.get(i.id) ?? []);
	return (
		<div className="flex max-h-[560px] flex-col overflow-y-auto">
			{rows.map((r) => (
				<div key={r.id} className="flex shrink-0 items-center">
					<span
						className="flex shrink-0 justify-end"
						style={{ width: railIndent(r.depth) + (nested ? 18 : 0) }}
					>
						{nested && r.hasChildren && (
							<button
								type="button"
								aria-expanded={r.open}
								aria-label={`${r.open ? "Close" : "Open"} ${r.item.title}`}
								onClick={() => flip(r.id)}
								className="flex size-4 items-center justify-center text-text-3"
							>
								<ChevronRight
									aria-hidden
									className={cn("size-3", r.open && "rotate-90")}
								/>
							</button>
						)}
					</span>
					<div className="min-w-0 flex-1">
						<StartedRow item={r.item} onOpenSubagent={noop} />
					</div>
					{nested && <Below row={r} />}
				</div>
			))}
		</div>
	);
}

const LAST = ["Found 14 callers in 6 files", "The writer quotes every field", "Two parsers disagree on empty rows"];
const MODEL = ["Haiku 5.5", "Opus 5.6"];
const KIDS = new Map<string, number>();
for (const a of AGENTS)
	if (a.parentSessionId) KIDS.set(a.parentSessionId, (KIDS.get(a.parentSessionId) ?? 0) + 1);
const STATUS = { running: "working", completed: "done", failed: "failed", cancelled: "interrupted" } as const;
const STATE = new Map(AGENTS.map((a, i) => [a.sessionId, { a, i }]));

/** One sub-agent in two lines: what it was asked, then its model and the last thing it said. */
function AgentRow({ r, toggle, nested }: { r: TreeRow<StartedItem>; toggle?: () => void; nested: boolean }) {
	const { a, i } = STATE.get(r.id) as { a: SubagentSummary; i: number };
	const live = a.state === "running";
	const mins = Math.max(1, Math.round((Date.parse("2026-11-12T15:15:00Z") - Date.parse(a.startedAt)) / 60_000));
	return (
		<div
			className="group flex min-w-0 items-start rounded-control py-1.5 pr-2 hover:bg-surface-3"
			style={{ paddingLeft: nested ? Math.min(r.depth, 4) * 14 : 0 }}
		>
			{nested && r.hasChildren ? (
				<button
					type="button"
					aria-expanded={r.open}
					aria-label={`${r.open ? "Close" : "Open"} ${a.title}`}
					onClick={toggle}
					className="-my-0.5 flex size-6 shrink-0 items-center justify-center text-text-3"
				>
					<ChevronRight aria-hidden className={cn("size-3.5", r.open && "rotate-90")} />
				</button>
			) : (
				<span className={nested ? "w-6 shrink-0" : "w-2 shrink-0"} />
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex min-w-0 items-center gap-2 text-body">
					<Status kind={STATUS[a.state]} showWord={false} fact={null} />
					<span className={cn("min-w-0 flex-1 truncate", live || a.state === "failed" ? "text-text-1" : "text-text-2")}>
						{a.title}
					</span>
					{KIDS.has(r.id) && (
						<span role="img" aria-label={`${KIDS.get(r.id)} sub-agents`} className="flex items-center gap-0.5 text-meta text-text-3 tabular-nums">
							<ListTree aria-hidden className="size-3" />
							{KIDS.get(r.id)}
							{!r.open && r.worstBelow && (
								<span role="img" aria-label={`under it: ${r.worstBelow}`} className="ml-0.5 flex">
									<Status kind={BELOW[r.worstBelow]} showWord={false} fact={null} />
								</span>
							)}
						</span>
					)}
					<span className="min-w-7 text-right text-meta text-text-3 tabular-nums">
						{mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`}
					</span>
				</span>
				<span className="flex min-w-0 items-center gap-1.5 pl-[22px] text-meta text-text-3">
					<AgentMark id="claude-code" className="size-3 shrink-0" />
					<span className="shrink-0">{MODEL[i % 2]}</span>
					<span className="min-w-0 flex-1 truncate">{LAST[i % 3]}</span>
				</span>
			</div>
		</div>
	);
}

const LANES: { title: string; status: "working" | "done" }[] = [
	{ title: "Write the CSV writer", status: "working" },
	{ title: "Update the export docs", status: "done" },
];

function BoxV2() {
	const live = tree(ITEMS, NONE).filter((r) => r.item.band !== "finished" || r.worstBelow);
	const head = "flex h-7 items-center justify-between px-2 text-meta text-text-3";
	return (
		<div className="flex flex-col">
			<div className={head}>
				<span>Threads</span>
				<span className="tabular-nums">{LANES.length}</span>
			</div>
			{LANES.map((l) => (
				<div key={l.title} className="flex h-7 items-center gap-2 px-2 text-body">
					<Status kind={l.status} showWord={false} fact={null} />
					<span className={cn("min-w-0 flex-1 truncate", l.status === "done" ? "text-text-2" : "text-text-1")}>{l.title}</span>
					<AgentMark id="claude-code" className="size-3.5" />
				</div>
			))}
			<div className={cn(head, "mt-2")}>
				<span>Sub-agents</span>
			</div>
			{live.map((r) => (
				<AgentRow key={r.id} r={r} nested={false} />
			))}
			<button type="button" className="flex h-8 items-center gap-2 rounded-control px-2 text-left text-body text-text-2 hover:bg-surface-3">
				<ListTree aria-hidden className="size-3.5" />
				<span className="flex-1">All sub-agents</span>
				<span className="text-meta text-text-3 tabular-nums">{AGENTS.length}</span>
				<ArrowUpRight aria-hidden className="size-3.5 text-text-3" />
			</button>
		</div>
	);
}

function TabV2() {
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set(["a", "a1", "c"]));
	const rows = tree(NEWEST, open);
	const count = (s: SubagentState) => AGENTS.filter((a) => a.state === s).length;
	return (
		<div className="flex flex-col">
			<div className="flex max-h-[560px] flex-col overflow-y-auto">
				{rows.map((r) => (
					<AgentRow
						key={r.id}
						r={r}
						nested
						toggle={() =>
							setOpen((o) => {
								const next = new Set(o);
								if (!next.delete(r.id)) next.add(r.id);
								return next;
							})
						}
					/>
				))}
			</div>
			<div className="flex h-8 items-center gap-3 px-2 text-meta text-text-3 tabular-nums">
				{(["running", "failed", "completed", "cancelled"] as const).map((s) => (
					<span key={s} className="flex items-center gap-1">
						<Status kind={STATUS[s]} showWord={false} fact={null} />
						{count(s)}
					</span>
				))}
				<span className="flex-1 text-right">{AGENTS.length} sub-agents</span>
			</div>
		</div>
	);
}

const OpenedV2 = () => (
	<div className="flex h-9 items-center gap-2 px-1 text-body">
		<span className="flex size-7 items-center justify-center text-text-3">
			<ArrowLeft role="img" aria-label="Back to sub-agents" className="size-4" />
		</span>
		<span className="min-w-0 truncate text-text-3">Map the export code</span>
		<ChevronRight aria-hidden className="size-3 shrink-0 text-text-3" />
		<span className="min-w-0 truncate text-text-3">Trace the CSV path</span>
		<ChevronRight aria-hidden className="size-3 shrink-0 text-text-3" />
		<Status kind="failed" showWord={false} fact={null} />
		<span className="shrink-0 text-text-1">Read the quoting rules</span>
	</div>
);

const frame = (body: React.ReactNode) => (
	<div className="w-[380px] rounded-pool bg-surface-1 p-2">{body}</div>
);

export const subagentStudy: GallerySection[] = [
	{ id: "f2v2-box", title: "F2 v2 box: started threads, live sub-agents, the way to all", render: () => frame(<BoxV2 />) },
	{ id: "f2v2-tab", title: "F2 v2 tab: every sub-agent as a tree", render: () => frame(<TabV2 />) },
	{ id: "f2v2-opened", title: "F2 v2: one opened, with its path and the way back", render: () => frame(<OpenedV2 />) },
	{
		id: "f2-box-today",
		title: "F2 box today: 55 sub-agents, flat",
		render: () =>
			frame(
				<DetailsStarted
					started={[]}
					subagents={AGENTS}
					harness="claude-code"
					onOpenSubagent={noop}
				/>,
			),
	},
	{
		id: "f2-box-direct",
		title: "F2 candidate 2a-A: direct children only",
		render: () => frame(<Box mark={false} />),
	},
	{
		id: "f2-box-direct-mark",
		title: "F2 candidate 2a-B: direct children, the state below, the history",
		render: () => frame(<Box mark />),
	},
	{
		id: "f2-tab-flat",
		title: "F2 candidate 2b-A: history by time, indented",
		render: () => frame(<Tab nested={false} />),
	},
	{
		id: "f2-tab-tree",
		title: "F2 candidate 2b-B: history as a tree, live branches open",
		render: () => frame(<Tab nested />),
	},
];
