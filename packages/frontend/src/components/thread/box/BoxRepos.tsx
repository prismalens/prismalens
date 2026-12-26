// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type PullRequest,
	prHostTerms,
	prLabel,
	type ThreadContext,
} from "@prismalens/contracts";
import {
	Eye,
	Folder,
	FolderGit2,
	FolderTree,
	FolderX,
	type LucideIcon,
	RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { fact } from "@/components/kit/fact";
import { focusable, isMenuKey } from "@/components/kit/Menu";
import { MARK_TONE_CLASS, MARKS } from "@/components/kit/marks";
import { KitPopover } from "@/components/kit/Popover";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { GLYPH, GLYPH_COL } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Ring } from "@/components/shared/Ring";
import { useWatchPullRequest } from "@/lib/api/hooks/use-thread-pull-requests";
import { cn } from "@/lib/utils";
import { checksTitle, watching } from "../panel/PullRequests";
import { checksFixMessage } from "../panel/pr-fix";
import type { useDetailsCard } from "../panel/use-details-card";
import { useAgentRequest } from "../send-turn";
import { tokenCount } from "../session/session-words";
import { headerPr, PrSurface } from "../ThreadPrChip";
import { BoxAct, BoxMore, BoxRow, SMALL } from "./BoxRow";
import { prSays, prTone, reposOf } from "./box-readings";

type Workspace = NonNullable<ThreadContext["workspace"]>;
type Repo = Workspace["repos"][number];
type Card = ReturnType<typeof useDetailsCard>;

/**
 * Where a thread works, as one icon on its branch. A new worktree of its own is the usual case
 * (`DEFAULT_RUN_WORKSPACE_SETTINGS.method`), so that one is the plain sign and the person's own
 * folder, whose open files the agent can touch, is the one to notice.
 */
const PLACE: Record<
	"worktree" | "own" | "gone",
	{ icon: LucideIcon; says: string }
> = {
	worktree: { icon: FolderTree, says: "Its own worktree" },
	own: { icon: Folder, says: "Your own folder" },
	gone: { icon: FolderX, says: "The folder was removed" },
};
const placeOf = (r: Repo, layout: Workspace["layout"]) =>
	r.missing
		? "gone"
		: layout === "folder" || layout === "in_place"
			? "own"
			: "worktree";

export interface ReposProps {
	threadId: string;
	context: ThreadContext;
	card: Card;
	onOpenDiff?: (() => void) | undefined;
	onOpenPr: (prId: string) => void;
	/** Reads the thread's place, changes and pull requests again. */
	onRefresh: () => void;
}

/** The most repositories drawn before "N more". */
const MOST = 5;

/** Each repository the thread works in: one line alone, two with its name where there are several. */
export function Repos(p: ReposProps) {
	const [all, setAll] = useState(false);
	const { workspace } = p.context;
	const { repos, loose } = reposOf(
		workspace?.repos ?? [],
		p.context.pullRequests as PullRequest[],
	);
	const shown = all || repos.length <= MOST ? repos : repos.slice(0, MOST);
	const hidden = repos.slice(shown.length).flatMap((r) => r.prs);
	const worst =
		hidden.find((x) => x.tone === "failing") ??
		hidden.find((x) => x.tone === "attention") ??
		hidden.find(checksRun);
	return (
		<>
			{workspace &&
				shown.map(({ repo, prs }) => (
					<RepoLines
						key={repo.name}
						{...p}
						repo={repo}
						prs={prs}
						workspace={workspace}
						named={repos.length > 1}
					/>
				))}
			{repos.length > shown.length && (
				<BoxMore
					id="repos-more"
					count={repos.length - shown.length}
					what="repositories"
					mark={
						worst && (
							<span className="pr-1">
								<PullIcon pr={worst} />
							</span>
						)
					}
					onOpen={() => setAll(true)}
				/>
			)}
			{loose.map(({ name, prs }) => (
				<BoxRow
					key={name}
					id="repo-linked"
					icon={FolderGit2}
					label={name.split("/").pop() ?? name}
					hint={name}
					act={<Pull {...p} prs={prs} />}
				/>
			))}
		</>
	);
}

function RepoLines(
	p: ReposProps & {
		repo: Repo;
		prs: PullRequest[];
		workspace: Workspace;
		named: boolean;
	},
) {
	const { repo: r, card, named } = p;
	const changes = (
		<Changes repo={r} onOpen={p.onOpenDiff} onRefresh={p.onRefresh} />
	);
	const pull = p.prs.length > 0 && <Pull {...p} prs={p.prs} />;
	const line = (
		<div
			data-testid="details-repo"
			className={cn(
				// A finger has no hover, so there a long branch takes its own line whole.
				"flex min-w-0 items-center touch:flex-wrap",
				named
					? "h-6 pr-1 pl-8 text-meta text-text-3 touch:h-auto touch:min-h-9"
					: "h-7 pr-1 pl-2 text-body text-text-2 touch:h-auto touch:min-h-11",
			)}
		>
			<Branch repo={r} workspace={p.workspace} named={named} />
			{pull}
			<span className="flex-1" />
			{!named && changes}
		</div>
	);
	// The menu's Git steps are about the repository it was opened on.
	const pick = () => {
		if (named) card.selectRepo(r.name);
	};
	const pickOn = (when: boolean) => when && pick();
	return (
		<Surface id="thread.details" ctx={card.ctx}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: its menu is the Surface's, by mouse, keys and touch */}
			<div
				className="flex min-w-0 flex-col rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
				onContextMenuCapture={pick}
				onKeyDownCapture={(e) => pickOn(isMenuKey(e))}
				onPointerDownCapture={(e) => pickOn(e.pointerType === "touch")}
			>
				{named && (
					<BoxRow
						id="repo-name"
						icon={FolderGit2}
						label={r.name}
						hint={r.name}
						act={<span className="pr-1">{changes}</span>}
					/>
				)}
				{line}
			</div>
		</Surface>
	);
}

/** Both ends of a long name stay readable, since branches differ mostly at the end. Its row says it whole. */
function MiddleCut({ children: name }: { children: string }) {
	const cut =
		name.length > 24
			? name.length - 8
			: name.length > 12
				? name.length - 6
				: name.length;
	return (
		<span
			aria-hidden
			className="flex min-w-0 pointer-coarse:block pointer-coarse:break-words"
		>
			<Text overflow="truncate" told className="pointer-coarse:break-all">
				{name.slice(0, cut)}
			</Text>
			<span className="shrink-0">{name.slice(cut)}</span>
		</span>
	);
}

function Branch({
	repo: r,
	workspace,
	named,
}: {
	repo: Repo;
	workspace: Workspace;
	named: boolean;
}) {
	const place = placeOf(r, workspace.layout);
	const { icon: Icon, says } = PLACE[place];
	const loose = !r.branch && !!r.tip;
	const name = r.branch ?? (r.tip ? `at ${r.tip.slice(0, 7)}` : "No branch");
	const whole = loose
		? `On no branch, ${name}${r.from ? `, from ${r.from}` : ""}`
		: name;
	return (
		<Hint label={whole} meta={`${says}: ${workspace.cwd}`} side="left">
			<span
				ref={focusable}
				role="note"
				aria-label={`${whole}. ${says}`}
				data-testid="details-branch"
				data-part="branch"
				data-is={place === "gone" ? "gone" : loose ? "detached" : "on"}
				className={cn(
					"flex min-w-0 items-center rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent",
					named ? "gap-1.5" : "gap-2",
				)}
				{...fact("branch")}
			>
				<span
					aria-hidden
					className={named ? "flex shrink-0" : GLYPH_COL}
					data-part="place"
					data-is={place}
				>
					<Icon
						className={cn(
							named ? "size-3.5" : GLYPH,
							place === "gone" ? "text-warn" : "text-text-3",
						)}
					/>
				</span>
				<MiddleCut>{name}</MiddleCut>
			</span>
		</Hint>
	);
}

const count = (n: number) => (n < 10_000 ? String(n) : tokenCount(n));

/** Lines added and removed; a side with none is left out, and no change says nothing. */
function Changes({
	repo: r,
	onOpen,
	onRefresh,
}: {
	repo: Repo;
	onOpen?: (() => void) | undefined;
	onRefresh: () => void;
}) {
	const { additions: add, deletions: del } = r;
	const at = { "data-testid": "details-changes", "data-part": "changes" };
	if (r.missing) return null;
	if (add === null || del === null)
		return (
			<Hint label="Changes didn't load. Press to read again" side="left">
				<button
					type="button"
					aria-label="Changes didn't load. Read again"
					onClick={onRefresh}
					className={cn(SMALL, "w-7 text-text-3 touch:w-9")}
					data-is="unread"
					{...at}
				>
					<RefreshCw aria-hidden className="size-3.5" />
				</button>
			</Hint>
		);
	if (!add && !del) return null;
	const since = `Since this thread started, at ${r.head.slice(0, 7)}. Committed or not`;
	return (
		<Hint label="Show changes" meta={since} side="left">
			<button
				type="button"
				aria-label={`${add} lines added, ${del} removed. ${since}`}
				onClick={onOpen}
				className={cn(
					SMALL,
					"min-w-6 justify-end gap-1 px-1 font-mono text-mono tabular-nums",
				)}
				data-is="some"
				{...at}
				{...fact("changes")}
			>
				{add > 0 && <span className="text-ok">+{count(add)}</span>}
				{del > 0 && <span className="text-danger">−{count(del)}</span>}
			</button>
		</Hint>
	);
}

const checksRun = (pr: PullRequest) =>
	(pr.tone === "open" || pr.tone === "ready") && pr.checks.pending > 0;

/** The product's own mark for a pull request; checks still running turn as a ring. */
function PullIcon({ pr }: { pr: PullRequest }) {
	if (checksRun(pr)) return <Ring className="size-3.5 text-accent" />;
	const mark = MARKS.changeRequest;
	const Icon =
		(mark.icons as Partial<Record<PullRequest["tone"], LucideIcon>>)[pr.tone] ??
		mark.icon;
	return (
		<Icon
			aria-hidden
			className={cn("size-3.5", MARK_TONE_CLASS[mark.tones[pr.tone]])}
		/>
	);
}

/** A repository's pull request, right after its branch, and the eye that says it wakes the thread. */
function Pull({ prs, ...p }: ReposProps & { prs: PullRequest[] }) {
	const lead = headerPr(prs);
	const watch = useWatchPullRequest(p.threadId);
	if (!lead) return null;
	const rest = prs.filter((x) => x.id !== lead.id).reverse();
	const says = prSays(lead);
	const tone = prTone(lead);
	const label = prLabel(lead.host, lead.number);
	const own = p.context.ownPrIds?.includes(lead.id) ?? false;
	const open = lead.state === "open" || lead.state === "draft";
	const read = p.card.pulls?.find((x) => x.id === lead.id);
	const on = watch.wants(lead.id) ?? !!(read?.watch && watching(read.watch));
	const flip = open && read ? () => watch.set(lead.id, !on) : undefined;
	return (
		<PrSurface
			pr={lead}
			own={own}
			onOpen={p.onOpenPr}
			onRefresh={p.onRefresh}
			{...(flip ? { watch: { on, flip } } : {})}
		>
			<span
				className="group/pull flex shrink-0 items-center rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent"
				data-testid="details-pr"
				data-tone={tone}
				data-part="pull"
				data-is={checksRun(lead) ? "running" : lead.tone}
				{...fact("pr")}
			>
				<KitPopover
					family="picker"
					align="end"
					label={`Pull request ${label}`}
					hint={[lead.title, says].filter(Boolean).join(" · ")}
					trigger={
						<button
							type="button"
							aria-label={`${label}, ${says}${rest.length ? `, and ${rest.length} more` : ""}`}
							className={cn(
								SMALL,
								"gap-1 px-1 tabular-nums",
								tone === "danger"
									? "text-danger"
									: tone
										? "text-warn"
										: "text-text-2",
							)}
						>
							<PullIcon pr={lead} />
							{prHostTerms(lead.host).numberPrefix}
							{lead.number}
							{rest.length > 0 && (
								<span className="text-text-3">+{rest.length}</span>
							)}
						</button>
					}
				>
					<PullCard {...p} pr={lead} says={says} own={own} rest={rest} />
				</KitPopover>
				{flip ? (
					<Hint
						label={
							on
								? "Wakes this thread when a check fails or a review comes"
								: `Watch ${label}`
						}
						meta={on ? "Press to stop watching" : undefined}
						side="bottom"
					>
						{/* Unwatched it shows nothing: hover and focus offer it in the room it keeps, and on
						    touch a hold opens the menu, so an unseen button never takes a tap. */}
						<button
							type="button"
							aria-pressed={on}
							aria-label={`Watch ${label}`}
							onClick={flip}
							data-testid="details-watch"
							data-part="watch"
							data-is={on ? "on" : "off"}
							className={cn(
								SMALL,
								"w-6 touch:w-9",
								on
									? "text-accent"
									: "text-text-3 opacity-0 hover:opacity-100 focus-visible:opacity-100 group-hover/pull:opacity-70 touch:pointer-events-none",
							)}
						>
							<Eye aria-hidden className="size-3.5" />
						</button>
					</Hint>
				) : (
					<span className="w-6 touch:w-9" data-part="watch" data-is="none" />
				)}
			</span>
		</PrSurface>
	);
}

/** What a press on the pull request shows: what is wrong by name, with the fix beside it. */
function PullCard({
	pr,
	says,
	own,
	rest,
	onOpenPr,
}: ReposProps & {
	pr: PullRequest;
	says: string;
	own: boolean;
	rest: PullRequest[];
}) {
	const ask = useAgentRequest();
	const [sent, setSent] = useState(false);
	const label = prLabel(pr.host, pr.number);
	const checks = checksTitle(pr.checks);
	return (
		<div className="flex flex-col gap-1 p-3 text-body">
			<Text overflow="wrap" className="text-text-1">
				{pr.title || label}
			</Text>
			<Text overflow="wrap" className="text-meta text-text-3">
				{[label, says, checks].filter(Boolean).join(" · ")}
			</Text>
			<span className="-mx-2 mt-1 flex">
				{own && pr.tone === "failing" && (
					<BoxAct
						label={sent ? "Sent" : "Fix"}
						hint={`Ask the agent to fix ${label}`}
						tone="danger"
						off={sent}
						onSelect={() => {
							setSent(true);
							void ask(checksFixMessage(pr));
						}}
					/>
				)}
				<BoxAct
					label="Open"
					hint={`Open ${label}`}
					testId="details-pr-open"
					onSelect={() => onOpenPr(pr.id)}
				/>
			</span>
			{rest.map((x) => (
				<button
					key={x.id}
					type="button"
					onClick={() => onOpenPr(x.id)}
					className="-mx-2 flex h-7 min-w-0 items-center gap-2 rounded-control px-2 text-left text-meta text-text-2 outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent touch:h-11"
				>
					<PullIcon pr={x} />
					<span className="shrink-0 tabular-nums">
						{prLabel(x.host, x.number)}
					</span>
					<Text overflow="truncate">{x.title || prSays(x)}</Text>
				</button>
			))}
		</div>
	);
}
