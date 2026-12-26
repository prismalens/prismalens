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
import { BrandMark, brandMarkId } from "@/components/icons/brand-marks";
import { fact } from "@/components/kit/fact";
import { focusable, isMenuKey } from "@/components/kit/Menu";
import { KitPopover } from "@/components/kit/Popover";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { GLYPH } from "@/components/shared/glyph";
import { Hint } from "@/components/shared/Hint";
import { Count, Stay } from "@/components/shared/Stay";
import { Skeleton } from "@/components/ui/skeleton";
import { useWatchPullRequest } from "@/lib/api/hooks/use-thread-pull-requests";
import { cn } from "@/lib/utils";
import { checksTitle, watching } from "../panel/PullRequests";
import { checksFixMessage } from "../panel/pr-fix";
import type { useDetailsCard } from "../panel/use-details-card";
import { useAgentRequest } from "../send-turn";
import { tokenCount } from "../session/session-words";
import { headerPr, PrSurface } from "../ThreadPrChip";
import { BoxAct, BoxMore, BoxRow, BoxWait, SMALL } from "./BoxRow";
import { prSays, prTone, reposOf } from "./box-readings";
import { checksRun, PullIcon } from "./PullIcon";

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
	/** The first message is being answered, so with no workspace yet its worktree is being made. */
	making: boolean;
}

/** The most repositories drawn before "N more". */
const MOST = 5;

/**
 * The name a person knows a repository by: its host's, with the host's mark. One with no remote has
 * its folder's; a thread's only checkout is called `repo` on disk, so the project names that one.
 */
const nameOf = (r: Repo, context: ThreadContext, several: boolean) =>
	r.gitRepo ??
	(!several && context.kind === "project"
		? (context.project.name.split("/").pop() ?? r.name)
		: r.name);
const hostMark = (host: string | null | undefined) =>
	host && brandMarkId(host) ? <BrandMark id={host} className={GLYPH} /> : null;

/** Each repository the thread works in, on two lines. */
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
	const making = p.making && !workspace && p.context.kind === "project";
	return (
		<>
			{making && <RepoWait />}
			{workspace &&
				shown.map(({ repo, prs }) => (
					<RepoLines
						key={repo.name}
						{...p}
						repo={repo}
						prs={prs}
						workspace={workspace}
						several={repos.length > 1}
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
					mark={hostMark(prs[0]?.host)}
					label={<RepoName>{name}</RepoName>}
					hint={name}
					act={<Pull {...p} prs={prs} />}
				/>
			))}
		</>
	);
}

/** The room of one repository's two lines, so its folder arriving moves nothing. */
const RepoWait = () => (
	<div aria-busy data-part="branch" data-is="making">
		<BoxWait icon={FolderGit2} />
		<div className="flex h-6 items-center pl-8 touch:min-h-9">
			<Skeleton className="h-2.5 w-32" />
		</div>
	</div>
);

function RepoLines(
	p: ReposProps & {
		repo: Repo;
		prs: PullRequest[];
		workspace: Workspace;
		several: boolean;
	},
) {
	const { repo: r, card, several } = p;
	const name = nameOf(r, p.context, several);
	// Changes and a pull request keep their room before they come, so neither cuts a name anew.
	const changes = (
		<Stay
			show={!r.missing && (r.additions !== 0 || r.deletions !== 0)}
			className="flex justify-end"
		>
			<Changes repo={r} onOpen={p.onOpenDiff} onRefresh={p.onRefresh} />
		</Stay>
	);
	const pull = (
		<Stay show={p.prs.length > 0} className="flex justify-end">
			<Pull {...p} prs={p.prs} />
		</Stay>
	);
	const line = (
		<div
			data-testid="details-repo"
			// A finger has no hover, so there a long branch takes its own line whole.
			className="flex h-6 min-w-0 items-center justify-between pr-1 pl-8 text-meta text-text-3 touch:h-auto touch:min-h-9 touch:flex-wrap"
		>
			<Branch repo={r} workspace={p.workspace} />
			<span className="ml-auto min-w-26 shrink-0 touch:min-w-30">{pull}</span>
		</div>
	);
	// The menu's Git steps are about the repository it was opened on.
	const pick = () => {
		if (several) card.selectRepo(r.name);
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
				<BoxRow
					id="repo-name"
					icon={FolderGit2}
					mark={hostMark(r.gitRepo && r.gitHost)}
					label={<RepoName>{name}</RepoName>}
					hint={name}
					act={<span className="min-w-22 shrink-0 pr-1">{changes}</span>}
				/>
				{line}
			</div>
		</Surface>
	);
}

/** The name cut for the eye, and whole for a screen reader. */
const RepoName = ({ children: name }: { children: string }) => (
	<>
		<span className="sr-only">{name}</span>
		<MiddleCut>{name}</MiddleCut>
	</>
);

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

function Branch({ repo: r, workspace }: { repo: Repo; workspace: Workspace }) {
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
				className="flex min-w-0 items-center gap-1.5 rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent"
				{...fact("branch")}
			>
				<span
					aria-hidden
					className="flex shrink-0"
					data-part="place"
					data-is={place}
				>
					<Icon
						className={cn(
							"size-3.5",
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
				{add > 0 && (
					<span className="text-ok">
						<Count>{`+${count(add)}`}</Count>
					</span>
				)}
				{del > 0 && (
					<span className="text-danger">
						<Count>{`−${count(del)}`}</Count>
					</span>
				)}
			</button>
		</Hint>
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
								"w-6 transition-[opacity,color] duration-(--dur-fast) ease-(--ease-out) touch:w-9",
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
