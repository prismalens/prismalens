// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadStatus } from "@prismalens/contracts";
import { Bot, ChevronRight, GitPullRequest, ListTree } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { RowBadges } from "@/components/shell/RowBadges";
import { RowProjectMark } from "@/components/shell/RowLines";
import { StatusMark } from "@/components/shell/ThreadTree";
import { type Band, type TreeRow, treeRows, type Worst } from "@/lib/family-tree";
import { cn } from "@/lib/utils";
import type { GallerySection } from "./gallery";

interface T {
	id: string;
	parent?: string;
	title: string;
	project?: string;
	status: ThreadStatus;
	age: string;
	pr?: number;
	harness?: string;
	/** Sub-agents running inside it. */
	subs?: number;
	/** Finished, and not opened since. */
	unread?: boolean;
	say?: string;
}

const API = "booklogr/api";
const PAY = "acme/payments";
const THREADS: T[] = [
	{ id: "a", title: "Ship the billing export", project: PAY, status: "working", age: "22m", pr: 501, subs: 2 },
	{ id: "a1", parent: "a", title: "Write the CSV writer", project: PAY, status: "working", age: "21m", pr: 502, subs: 1 },
	{ id: "a11", parent: "a1", title: "Benchmark a million rows", project: PAY, status: "question", age: "4m", say: "Which machine size?" },
	{ id: "a12", parent: "a1", title: "Test quoted fields", project: PAY, status: "done", age: "9m", unread: true, pr: 504 },
	{ id: "a2", parent: "a", title: "Update the export docs", project: PAY, status: "done", age: "15m", harness: "codex" },
	{ id: "b", title: "Upgrade the date library", project: API, status: "waiting", age: "3m", harness: "codex" },
	{ id: "b1", parent: "b", title: "Fix the timezone tests", project: API, status: "working", age: "22m", pr: 511 },
	{ id: "b11", parent: "b1", title: "Find the flaky DST test", project: API, status: "working", age: "21m" },
	{ id: "b111", parent: "b11", title: "Re-run on a UTC runner", project: API, status: "approval", age: "2m", say: "Run the suite on a new runner?" },
	{ id: "c", title: "Rename the settings keys", project: API, status: "done", age: "5m", pr: 530, unread: true, harness: "codex" },
	{ id: "d", title: "Review the open pull requests", status: "done", age: "30m" },
	{ id: "d1", parent: "d", title: "Review #486", project: PAY, status: "failed", age: "33m", say: "Checkout failed" },
	{ id: "d2", parent: "d", title: "Review #491", project: PAY, status: "working", age: "21m", harness: "codex" },
	{ id: "e", title: "Explain the retry policy", project: API, status: "done", age: "1h" },
	{ id: "f", title: "Plan the search page", status: "working", age: "8m", subs: 3 },
];
const NEEDS: ThreadStatus[] = ["question", "approval", "failed"];
const bandOf = (t: T): Band =>
	t.status === "failed"
		? "failed"
		: NEEDS.includes(t.status)
			? "needs"
			: t.status === "working"
				? "working"
				: "rest";
/** Eight levels, and titles that do not fit or read right to left. */
const HARD: T[] = [
	...Array.from({ length: 8 }, (_, i): T => ({
		id: `h${i}`,
		...(i ? { parent: `h${i - 1}` } : {}),
		title: `Level ${i + 1}: check the export`,
		project: PAY,
		status: i === 7 ? "approval" : "working",
		age: `${i + 2}m`,
		...(i === 7 ? { say: "Delete the old export files?" } : {}),
	})),
	{ id: "l1", title: "Investigate why the nightly export job sometimes writes the header row twice", project: "a-very-long-organisation/an-even-longer-repository", status: "working", age: "128d", pr: 128455, subs: 40 },
	{ id: "l2", parent: "l1", title: "Supercalifragilistic_export_writer_configuration_v2", project: PAY, status: "done", age: "59m", unread: true, pr: 9 },
	{ id: "l3", title: "\u05D1\u05D3\u05D9\u05E7\u05EA \u05D4\u05D9\u05D9\u05E6\u05D5\u05D0", project: API, status: "done", age: "2h" },
	{ id: "l4", title: "\u30A8\u30AF\u30B9\u30DD\u30FC\u30C8\u3092\u78BA\u8A8D\u3059\u308B", project: API, status: "failed", age: "1h", say: "Exited 1" },
	{ id: "l5", title: "x", status: "done", age: "3h" },
];
const byId = new Map([...THREADS, ...HARD].map((t) => [t.id, t]));
const familyOf = (id: string) =>
	[...THREADS, ...HARD].filter((t) => {
		for (let p: T | undefined = t; p; p = p.parent ? byId.get(p.parent) : undefined)
			if (p.id === id) return true;
		return false;
	});
const BELOW: Record<Worst, ThreadStatus> = {
	needs: "question",
	failed: "failed",
	unread: "done",
	working: "working",
};
const WORD: Partial<Record<ThreadStatus, string>> = {
	working: "Working",
	waiting: "Waiting",
	done: "Done",
};

const badges = (t: T) =>
	({
		harness: t.harness ?? "claude-code",
		model: null,
		commits: 0,
		pr: t.pr ? { number: t.pr, tone: "open", count: 1 } : null,
	}) as unknown as ComponentProps<typeof RowBadges>["t"];

/** The mark column: always there, so every title starts at the same edge. */
const ProjectSlot = ({ t }: { t: T }) => (
	<span className="flex size-4 shrink-0 items-center justify-center">
		{t.project ? (
			<RowProjectMark t={{ projectName: t.project, repositoryId: null }} named={false} />
		) : (
			<span aria-hidden className="size-3.5 rounded-[4px] border border-text-3/50 border-dashed" />
		)}
	</span>
);

/** Bright asks for you: it waits on you, or finished unread. Working is dimmer, read is dimmest. */
const tone = (t: T) =>
	NEEDS.includes(t.status) || t.unread
		? "font-medium text-text-1"
		: t.status === "working"
			? "text-text-2"
			: "text-text-3";

const State = ({ t, words }: { t: T; words?: boolean }) => (
	<span className="flex shrink-0 items-center gap-1 text-meta text-text-3 tabular-nums">
		<StatusMark status={t.status} />
		{words && !t.parent && WORD[t.status]}
		<span className="min-w-6 text-right">{t.age}</span>
	</span>
);

const Subs = ({ n }: { n?: number | undefined }) =>
	n ? (
		<span role="img" aria-label={`${n} sub-agents running`} className="flex items-center gap-0.5 tabular-nums">
			<Bot aria-hidden className="size-3.5" />
			{n}
		</span>
	) : null;

/** The worst state under a closed row, always beside the tree glyph so it is never read as the row's own. */
const Under = ({ worst }: { worst: Worst }) => (
	<span role="img" aria-label={`Under it: ${worst}`} className="flex items-center gap-0.5 text-text-3">
		<ListTree aria-hidden className="size-3" />
		<StatusMark status={BELOW[worst]} />
	</span>
);

const STEP = 14;
const stepOf = (d: number) => Math.min(d, 4) * STEP;

/** Elbows from a starter to each thread it started. */
function Rails({ row, last, touch }: { row: TreeRow<T>; last: readonly boolean[]; touch: boolean }) {
	const line = "pointer-events-none absolute border-text-3 opacity-80";
	return Array.from({ length: row.depth }, (_, i) => {
		const own = i === row.depth - 1;
		const left = stepOf(i) + (touch ? 24 : 14);
		return (
			// biome-ignore lint/suspicious/noArrayIndexKey: a rail per level, fixed by depth
			<span key={i} aria-hidden>
				{!last[i + 1] && <span className={cn(line, "top-0 bottom-0 border-l")} style={{ left }} />}
				{own && (
					<span className={cn(line, "top-0 h-[17px] w-2 rounded-bl-[5px] border-b border-l")} style={{ left }} />
				)}
			</span>
		);
	});
}

const nextLast = (rows: readonly TreeRow<T>[], at: number, depth: number) => {
	for (let i = at + 1; i < rows.length; i++) {
		const d = rows[i]?.depth ?? 0;
		if (d < depth) return true;
		if (d === depth) return false;
	}
	return true;
};

/** Families that wait on you first, each otherwise in the list's own order. */
const needyFirst = (ts: readonly T[]) => {
	const needy = (t: T) => !t.parent && familyOf(t.id).some((f) => NEEDS.includes(f.status));
	return [...ts.filter(needy), ...ts.filter((t) => !needy(t))];
};

function List({
	open: start,
	header,
	words,
	needs = "cards",
	threads = THREADS,
	touch = false,
}: {
	threads?: readonly T[];
	/** A phone: 44 px toggles and rows. */
	touch?: boolean;
	open: readonly string[];
	header?: boolean;
	words?: boolean;
	/** Cards above the list, or one line that steps through the rows where they are. */
	needs?: "cards" | "line";
}) {
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set(start));
	const flip = (id: string) =>
		setOpen((o) => {
			const next = new Set(o);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const rows = treeRows(needs === "line" ? needyFirst(threads) : threads, (t) => t.id, (t) => t.parent ?? null, bandOf, (id) => open.has(id));
	const waiting = threads.filter((t) => NEEDS.includes(t.status));
	const Toggle = ({ r }: { r: TreeRow<T> }) => (
		<button
			type="button"
			aria-expanded={r.open}
			aria-label={`${r.open ? "Close" : "Open"} the threads it started`}
			onClick={() => flip(r.id)}
			className={cn(
				"flex shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-row-hover hover:text-text-1",
				touch ? "-my-1.5 h-11 w-11" : "-my-1 h-6 w-6",
			)}
		>
			<ChevronRight aria-hidden className={cn("size-3.5", r.open && "rotate-90")} />
		</button>
	);
	const last: boolean[] = [];
	return (
		<div className="flex flex-col text-body">
			{threads.length === 0 && (
				<p className="px-3 py-6 text-text-3">No threads yet. Start one with New.</p>
			)}
			{waiting.length === 0 ? null : needs === "line" ? (
				<button
					type="button"
					className="mx-1 mb-1 flex h-8 items-center gap-2 rounded-control bg-surface-2 px-2 text-left text-text-1 hover:bg-row-hover"
				>
					<StatusMark status="question" />
					<span className="flex-1">{waiting.length} need you</span>
					<span className="text-meta text-text-3">Next</span>
					<ChevronRight aria-hidden className="size-3.5 text-text-3" />
				</button>
			) : (
				<>
					<div className="flex items-center justify-between px-3 pt-1 pb-1 text-meta text-text-3">
						<span>Needs you</span>
						<span className="text-text-1 tabular-nums">{waiting.length}</span>
					</div>
					{waiting.map((t) => (
						<div key={t.id} className="mx-1 mb-1 flex flex-col gap-0.5 rounded-control bg-surface-2 px-2 py-1.5">
							<span className="flex min-w-0 items-center gap-2">
								<ProjectSlot t={t} />
								<span className="min-w-0 flex-1 truncate font-medium text-text-1">{t.title}</span>
								<State t={t} />
							</span>
							<span className="flex min-w-0 items-center gap-1.5 pl-6 text-meta text-text-3">
								<span className="max-w-[50%] shrink-0 truncate">{t.project ?? "No project"}</span>
								<span aria-hidden>·</span>
								<span className="min-w-0 flex-1 truncate text-text-2">{t.say}</span>
							</span>
						</div>
					))}
				</>
			)}
			{threads.length > 0 && <div className="px-3 pt-3 pb-1 text-meta text-text-3">Threads</div>}
			{rows.map((r, i) => {
				const t = r.item;
				last[r.depth] = nextLast(rows, i, r.depth);
				const ends = [...last];
				const family = r.hasChildren && r.depth === 0 ? familyOf(r.id) : null;
				const prs = family?.filter((f) => f.pr).length ?? 0;
				const sums = family && (
					<span className="flex shrink-0 items-center gap-2 text-meta text-text-3 tabular-nums">
						{!r.open && r.worstBelow && <Under worst={r.worstBelow} />}
						{prs > 0 && (
							<span role="img" aria-label={`${prs} pull requests`} className="flex items-center gap-0.5">
								<GitPullRequest aria-hidden className="size-3" />
								{prs}
							</span>
						)}
						<span role="img" aria-label={`${family.length} threads`}>{family.length}</span>
					</span>
				);
				const asHeader = header && family;
				const body = (depth: number, toggle: boolean) => (
					<div
						className="relative flex min-w-0 items-start py-1.5 pr-3 hover:bg-row-hover"
						style={{ paddingLeft: stepOf(depth) + 2 }}
					>
						{depth > 0 && <Rails row={r} last={ends} touch={touch} />}
						{toggle && r.hasChildren ? <Toggle r={r} /> : <span className={cn("shrink-0", touch ? "w-11" : "w-6")} />}
						<div className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="flex min-w-0 items-center gap-2">
								<ProjectSlot t={t} />
								<span className={cn("min-w-0 flex-1 truncate", tone(t))}>{t.title}</span>
								<State t={t} words={words} />
							</span>
							<span className="flex min-w-0 items-center gap-2 pl-6 text-meta text-text-3">
								<span className="min-w-0 flex-1 truncate">{t.project ?? "No project"}{needs === "line" && t.say && <span className="text-text-2"> · {t.say}</span>}</span>
								{!header && !r.open && sums}
								{!family && !r.open && r.worstBelow && <Under worst={r.worstBelow} />}
								<Subs n={t.subs} />
								<RowBadges t={badges(!header && family && !r.open ? { ...t, pr: undefined } : t)} />
							</span>
						</div>
					</div>
				);
				if (!asHeader) return <div key={r.id}>{body(r.depth, true)}</div>;
				return (
					<div key={r.id} className="mt-1">
						<div className="flex h-8 items-center gap-1 pr-3 pl-0.5">
							<Toggle r={r} />
							<span className="min-w-0 flex-1 truncate font-medium text-text-1">{t.title}</span>
							{sums}
						</div>
						{r.open && body(0, false)}
					</div>
				);
			})}
		</div>
	);
}

const ALL = ["a", "a1", "b", "b1", "b11", "d"];
const frame = (props: ComponentProps<typeof List>) => (
	<div className="w-[300px] bg-surface-1 py-2">
		<List {...props} />
	</div>
);

const HARD_OPEN = [...HARD.map((t) => t.id)];
export const familyStudy: GallerySection[] = [
	{ id: "f2v3-hard", title: "F2 v3: eight levels, long and non-Latin titles", render: () => frame({ open: HARD_OPEN, needs: "line", threads: HARD }) },
	{ id: "f2v3-empty", title: "F2 v3: no threads", render: () => frame({ open: [], needs: "line", threads: [] }) },
	{
		id: "f2v3-phone",
		title: "F2 v3: the phone drawer, 390 px screen",
		render: () => (
			<div className="w-[390px] bg-surface-1 py-2">
				<List open={["a", "a1"]} needs="line" touch />
			</div>
		),
	},
	{ id: "f2v3-cards", title: "F2 v3 N1: Needs you cards, now with the project", render: () => frame({ open: ["a", "a1"] }) },
	{ id: "f2v3-line", title: "F2 v3 N2: no section; one line steps through them", render: () => frame({ open: ["a", "a1"], needs: "line" }) },
	{ id: "f2v3-line-closed", title: "F2 v3 N2: closed", render: () => frame({ open: [], needs: "line" }) },
	{ id: "f2v2-starter-open", title: "F2 v2 A: the starter's row heads its family", render: () => frame({ open: ALL }) },
	{ id: "f2v2-starter-closed", title: "F2 v2 A: closed", render: () => frame({ open: [] }) },
	{ id: "f2v2-header-open", title: "F2 v2 B: a header over the family", render: () => frame({ open: ALL, header: true }) },
	{ id: "f2v2-header-closed", title: "F2 v2 B: closed", render: () => frame({ open: [], header: true }) },
	{ id: "f2v2-words", title: "F2 v2 A: status words on top rows", render: () => frame({ open: ["a"], words: true }) },
];
