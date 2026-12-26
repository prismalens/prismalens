// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AskAction,
	type AskActionChanges,
	askActionTitle,
	capitalTerm,
	prHostTerms,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import {
	ArrowUpFromLine,
	Check,
	CircleCheck,
	Clock3,
	Copy,
	ExternalLink,
	FileDiff,
	FolderGit2,
	GitBranch,
	GitCommitHorizontal,
	GitMerge,
	GitPullRequest,
	GitPullRequestDraft,
	type LucideIcon,
	MessageSquare,
	Trash2,
	Undo2,
	UserRound,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActionButton } from "@/components/kit/ActionButton";
import { DetailsCard, type DetailsRow } from "@/components/kit/DetailsCard";
import { fact } from "@/components/kit/fact";
import { KitPopover } from "@/components/kit/Popover";
import { type AnswerKeys, AskAnswers } from "@/components/shared/AskAnswers";
import { ASK_ANSWERS, MAX_SM_ANSWERS } from "@/components/shared/AskCommand";
import { AskFold } from "@/components/shared/AskFold";
import { turnChangesSearch } from "@/components/thread/diff/use-scoped-changes";
import { Button } from "@/components/ui/button";
import {
	type AskRequest,
	actionButton,
	actionHeading,
	checksCount,
	checksDone,
	checksState,
	counted,
	isRequest,
	isRisky,
	openOnHost,
} from "@/lib/ask-action";
import { cn } from "@/lib/utils";

const HOVER_MS = 150;
const COPIED_MS = 1500;
/** Rows a popover lists before it says how many more there are. */
const LISTED = 8;
/** A commit or an undo names its files on the card up to this many; past it they share one count. */
const FILES_INLINE = 3;

const ICON: Record<AskAction["kind"], [LucideIcon, string]> = {
	merge: [GitMerge, "text-done"],
	auto_merge_on: [GitMerge, "text-warn"],
	auto_merge_off: [GitMerge, "text-text-3"],
	mark_ready: [GitPullRequest, "text-ok"],
	open_pr: [GitPullRequest, "text-ok"],
	commit: [GitCommitHorizontal, "text-ok"],
	push: [ArrowUpFromLine, "text-ok"],
	undo_turn: [Undo2, "text-warn"],
};

const dim = (v: ReactNode) => (
	<span className="text-text-3 tabular-nums">{v}</span>
);
const baseName = (path: string) => path.split("/").pop() || path;

/** `+42 −8`, each side only when it is known. */
function Lines({ add, del }: { add?: number; del?: number }) {
	if (add === undefined && del === undefined) return null;
	return (
		<span className="inline-flex gap-1 tabular-nums">
			{add !== undefined && (
				<span className={add ? "text-ok" : "text-text-3"}>+{add}</span>
			)}
			{del !== undefined && (
				<span className={del ? "text-danger" : "text-text-3"}>−{del}</span>
			)}
		</span>
	);
}

/**
 * One fact of the card that opens to what stands behind it: on a resting pointer, a press, a tap
 * or Enter. A press keeps it open; opened by the pointer it never takes focus.
 */
function Ref({
	label,
	rows,
	actions,
	className,
	testId,
	children,
}: {
	/** What it shows, in words: the button's name and the popover's. */
	label: string;
	rows: DetailsRow[];
	actions?: ReactNode;
	className?: string;
	testId: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const pinned = useRef(false);
	const took = useRef(false);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	const later = (next: boolean) => (e: React.PointerEvent) => {
		if (e.pointerType === "touch" || pinned.current) return;
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setOpen(next), HOVER_MS);
	};
	const all: DetailsRow[] = actions
		? [
				...rows,
				{
					id: "actions",
					group: "actions",
					label: "",
					control: (
						<div className="flex flex-wrap items-center gap-1 [&_a]:text-accent [&_button]:text-accent">
							{actions}
						</div>
					),
				},
			]
		: rows;
	return (
		<KitPopover
			family="picker"
			side="top"
			label={label}
			open={open}
			onOpenChange={(next) => {
				clearTimeout(timer.current);
				pinned.current = next;
				setOpen(next);
			}}
			trigger={
				<button
					type="button"
					aria-label={label}
					onPointerEnter={later(true)}
					onPointerLeave={later(false)}
					onClick={(e) => {
						// Already open under the pointer: the press keeps it, where a toggle would close it.
						if (!open || pinned.current) return;
						e.preventDefault();
						pinned.current = true;
					}}
					className={cn(
						"inline-flex h-6 min-w-0 items-center gap-1 rounded-control px-1.5 whitespace-nowrap tabular-nums outline-none hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-3 touch:h-11 [&_svg]:size-3.5 [&_svg]:shrink-0",
						className,
					)}
					data-testid={testId}
				>
					{children}
				</button>
			}
			contentProps={{
				onPointerEnter: () => clearTimeout(timer.current),
				onPointerLeave: later(false),
				onOpenAutoFocus: (e) => {
					took.current = pinned.current;
					if (!pinned.current) e.preventDefault();
				},
				onCloseAutoFocus: (e) => {
					if (!took.current) e.preventDefault();
				},
			}}
		>
			<DetailsCard rows={all} className="bg-transparent p-0" />
		</KitPopover>
	);
}

function OutLink({ href, children }: { href: string; children: string }) {
	return (
		<Button asChild variant="text" size="sm">
			<a href={href} target="_blank" rel="noreferrer">
				<ExternalLink aria-hidden />
				{children}
			</a>
		</Button>
	);
}

/** Copies one fact, and says so in place for a moment. */
function CopyFact({ text, children }: { text: string; children: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const t = setTimeout(() => setCopied(false), COPIED_MS);
		return () => clearTimeout(t);
	}, [copied]);
	return (
		<ActionButton
			action="decision.copy"
			ctx={{ title: text, copied: () => setCopied(true), facts: {} }}
			variant="text"
			size="sm"
		>
			{copied ? <Check aria-hidden /> : <Copy aria-hidden />}
			<span aria-live="polite">{copied ? "Copied" : children}</span>
		</ActionButton>
	);
}

/** The files, the first ones by name; the count stands for every file, and opens those the card holds. */
function fileRows(
	c: AskActionChanges,
	whole: boolean,
	showAll: () => void,
): DetailsRow[] {
	const shown = whole ? c.files : c.files.slice(0, LISTED);
	const more = (c.total ?? c.files.length) - shown.length;
	return [
		...shown.map(
			(f): DetailsRow => ({
				id: `file-${f.path}`,
				group: "facts",
				icon: FileDiff,
				label: baseName(f.path),
				value: <Lines add={f.additions} del={f.deletions} />,
			}),
		),
		...(more > 0
			? [
					{
						id: "files-more",
						group: "facts",
						label: counted(more, "more file"),
						quiet: true,
						...(shown.length < c.files.length ? { onOpen: showAll } : {}),
					} satisfies DetailsRow,
				]
			: []),
	];
}

function ViewChanges({
	threadId,
	turn,
}: {
	threadId: string;
	/** Only this turn's changes, by its id in the panel. */
	turn?: number;
}) {
	return (
		<Button asChild variant="text" size="sm">
			<Link
				to="/threads/$id"
				params={{ id: threadId }}
				search={
					turn === undefined ? { panel: "changes" } : turnChangesSearch(turn)
				}
			>
				<FileDiff aria-hidden />
				View changes
			</Link>
		</Button>
	);
}

function ChangesRef({
	changes: c,
	threadId,
	turn,
	from = [],
	count = false,
}: {
	changes: AskActionChanges | undefined;
	threadId: string;
	turn?: number;
	/** Say how many files beside the lines. */
	count?: boolean;
	/** What the changes come from, under the files. */
	from?: DetailsRow[];
}) {
	const [whole, setWhole] = useState(false);
	const lines = c && (c.additions !== undefined || c.deletions !== undefined);
	if (!c || (!lines && !c.total)) return null;
	const words = [
		c.total && counted(c.total, "file"),
		c.additions !== undefined && `${c.additions} added`,
		c.deletions !== undefined && `${c.deletions} removed`,
	].filter(Boolean);
	return (
		<Ref
			label={`Changes: ${words.join(", ")}`}
			rows={[...fileRows(c, whole, () => setWhole(true)), ...from]}
			actions={<ViewChanges threadId={threadId} turn={turn} />}
			className="text-body"
			testId="ask-action-changes"
		>
			{(!lines || (count && !!c.total)) && (
				<>
					<FileDiff aria-hidden className="text-text-3" />
					{counted(c.total ?? 0, "file")}
				</>
			)}
			{lines && <Lines add={c.additions} del={c.deletions} />}
		</Ref>
	);
}

const REVIEW: Record<
	NonNullable<AskRequest["reviews"]>[number]["state"],
	{ label: string; icon: LucideIcon; tone?: DetailsRow["tone"] }
> = {
	changes_requested: {
		label: "Changes requested by",
		icon: MessageSquare,
		tone: "warn",
	},
	approved: { label: "Reviewed by", icon: UserRound, tone: "ok" },
	commented: { label: "Commented on by", icon: MessageSquare },
	requested: { label: "Waits for", icon: UserRound },
};

function requestRows(a: AskRequest): DetailsRow[] {
	const row = { group: "facts" } as const;
	const terms = prHostTerms(a.host);
	const checks = a.checks;
	const state = checksState(checks);
	const rows: DetailsRow[] = [
		a.kind === "mark_ready"
			? { ...row, id: "state", icon: GitPullRequestDraft, label: "Draft" }
			: {
					...row,
					id: "state",
					icon: GitPullRequest,
					tone: "ok",
					label: "Open",
				},
	];
	if (checks && state === "failing") {
		const named = checks.failing.slice(0, LISTED);
		rows.push(
			...named.map(
				(name): DetailsRow => ({
					...row,
					id: `check-${name}`,
					icon: X,
					tone: "danger",
					label: name,
					value: dim("Failed"),
				}),
			),
		);
		const rest = checks.failed - named.length;
		if (rest > 0)
			rows.push({
				...row,
				id: "checks-failed",
				icon: X,
				tone: "danger",
				label: named.length
					? `${rest} more ${rest === 1 ? terms.check : terms.checks}`
					: capitalTerm(terms.checks),
				value: dim(named.length ? "Failed" : `${rest} failed`),
			});
		const others = [
			checks.passed && `${checks.passed} passed`,
			checks.running && `${checks.running} running`,
		].filter(Boolean);
		if (others.length)
			rows.push({
				...row,
				id: "checks-other",
				icon: checks.running ? Clock3 : Check,
				label: `Other ${terms.checks}`,
				value: dim(others.join(", ")),
			});
	} else if (checks)
		rows.push({
			...row,
			id: "checks",
			icon: state === "running" ? Clock3 : Check,
			...(state === "passing" && checks.passed
				? { tone: "ok" as const }
				: state === "running"
					? { tone: "warn" as const }
					: {}),
			label: state ? capitalTerm(terms.checks) : `No ${terms.checks}`,
			...(state === "running"
				? { value: dim(`${checks.total - checks.running} of ${checks.total}`) }
				: state === "passing"
					? {
							value: dim(
								checks.passed
									? `${checks.passed} of ${checks.total}`
									: "None failed",
							),
						}
					: {}),
		});
	for (const [verdict, look] of Object.entries(REVIEW)) {
		const who = a.reviews?.filter((r) => r.state === verdict) ?? [];
		if (who.length)
			rows.push({
				...row,
				id: `review-${verdict}`,
				icon: look.icon,
				tone: look.tone,
				label: look.label,
				value: (
					<span className="block max-w-32 truncate text-text-3">
						{who.map((r) => r.login).join(", ")}
					</span>
				),
			});
	}
	if (a.changes?.total)
		rows.push({
			...row,
			id: "files",
			icon: FileDiff,
			label: counted(a.changes.total, "file"),
			value: <Lines add={a.changes.additions} del={a.changes.deletions} />,
		});
	return rows;
}

const CHECK_MARK = { failing: X, running: Clock3, passing: Check } as const;
const CHECK_TONE = {
	failing: "text-danger",
	running: "text-warn",
	passing: "text-ok",
} as const;

function RequestRef({ a }: { a: AskRequest }) {
	const terms = prHostTerms(a.host);
	if (!a.number || !a.url) return null;
	const number = `${terms.numberPrefix}${a.number}`;
	const state = checksState(a.checks);
	const count = a.checks ? checksCount(a.checks) : null;
	const Pr = a.kind === "mark_ready" ? GitPullRequestDraft : GitPullRequest;
	const CheckIcon = state && CHECK_MARK[state];
	const says = {
		failing: `${count} ${count === "1" ? terms.check : terms.checks} failed`,
		running: `${terms.checks} running, ${count?.replace("/", " of ")} done`,
		passing: a.checks && checksDone(a.checks, terms.checks),
	};
	return (
		<Ref
			label={[`${terms.short} ${number}`, state && says[state]]
				.filter(Boolean)
				.join(", ")}
			rows={requestRows(a)}
			actions={
				<>
					<OutLink href={a.url}>{openOnHost(a.host)}</OutLink>
					<CopyFact text={a.url}>Copy link</CopyFact>
				</>
			}
			className={cn(
				"shrink-0 text-body max-[280px]:order-last max-[280px]:h-6 max-[280px]:basis-full max-[280px]:px-0",
				state === "passing" && !a.checks?.passed
					? "text-text-2"
					: state
						? CHECK_TONE[state]
						: a.kind === "mark_ready"
							? "text-text-2"
							: "text-ok",
			)}
			testId="ask-action-request"
		>
			<Pr aria-hidden />
			{number}
			{CheckIcon && (
				<span className="ml-0.5 inline-flex items-center gap-0.5">
					<CheckIcon aria-hidden />
					{count}
				</span>
			)}
		</Ref>
	);
}

function BranchRef({
	name,
	rows,
	actions,
	label,
	testId,
}: {
	name: string;
	rows: DetailsRow[];
	actions: ReactNode;
	label: string;
	testId: string;
}) {
	return (
		<Ref
			label={label}
			rows={[
				// The card may cut a long name; here it stands in full.
				{
					id: "branch",
					group: "facts",
					icon: GitBranch,
					mono: true,
					lines: 2,
					label: <span className="[overflow-wrap:anywhere]">{name}</span>,
				},
				...rows,
			]}
			actions={actions}
			className="font-mono text-mono text-text-2 hover:text-text-1 max-sm:h-auto max-sm:py-1 max-[280px]:min-h-6"
			testId={testId}
		>
			<GitBranch aria-hidden />
			{/* The popover holds the name whole. */}
			<span
				className="max-w-44 truncate max-sm:max-w-none max-sm:whitespace-normal max-sm:text-left max-sm:[overflow-wrap:anywhere]"
				data-full-text=""
			>
				{name}
			</span>
		</Ref>
	);
}

/** The head of the line between two branches, or two counts: which way the commits go. */
function FlowHead({ className }: { className: string }) {
	return (
		<svg
			aria-hidden
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.5}
			strokeLinecap="round"
			strokeLinejoin="round"
			className={className}
		>
			<path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" />
		</svg>
	);
}

/** Head, how many commits arrive and as how many, then the branch they land on. */
function Flow({
	a,
}: {
	a: Exclude<AskAction, { kind: "undo_turn" | "commit" }>;
}) {
	const squash =
		a.kind === "merge" || a.kind === "auto_merge_on"
			? a.method === "squash"
			: false;
	const lands =
		a.kind === "merge" || a.kind === "auto_merge_on"
			? "text-done"
			: a.kind === "push" || a.kind === "open_pr"
				? "text-ok"
				: "text-text-3";
	const line = (
		<i aria-hidden className="h-0.5 w-3.5 rounded-full bg-current" />
	);
	const commits =
		a.commits && a.kind !== "open_pr" && a.kind !== "push" ? a.commits : null;
	// A push names its target only when that is another branch than its own.
	const { base } = a;
	return (
		<span className="inline-flex min-w-0 flex-wrap items-center">
			{a.head && (
				<BranchRef
					name={a.head}
					label={`From ${a.head}`}
					rows={
						a.commits
							? [
									{
										id: "commits",
										group: "facts",
										icon: GitCommitHorizontal,
										label: counted(a.commits, "commit"),
									},
								]
							: []
					}
					actions={<CopyFact text={a.head}>Copy name</CopyFact>}
					testId="ask-action-head"
				/>
			)}
			{base && (
				// The arrow keeps to the branch it points at when a long name wraps the line.
				<span className="inline-flex min-w-0 items-center">
					<span
						className={cn("inline-flex items-center gap-1 text-meta", lands)}
						data-testid="ask-action-flow"
					>
						{a.head && line}
						{commits && (
							<span className="inline-flex items-center gap-0.5 tabular-nums">
								<span className="sr-only">
									{counted(commits, "commit")}
									{squash && commits > 1 ? " become 1" : ""}
								</span>
								<span aria-hidden>{commits}</span>
								{squash && commits > 1 && (
									<>
										<FlowHead className="size-2.5" />
										<span aria-hidden>1</span>
									</>
								)}
							</span>
						)}
						<FlowHead className="size-4" />
					</span>
					<BranchRef
						name={base}
						label={`Into ${base}`}
						rows={[
							{
								id: "repository",
								group: "facts",
								icon: FolderGit2,
								label: a.repository,
							},
						]}
						actions={
							a.repositoryUrl ? (
								<OutLink href={a.repositoryUrl}>{openOnHost(a.host)}</OutLink>
							) : null
						}
						testId="ask-action-base"
					/>
				</span>
			)}
		</span>
	);
}

/** What a commit takes in or an undo takes back: each file by name while they are few, else one count. */
function Files({
	a,
	threadId,
}: {
	a: Extract<AskAction, { kind: "undo_turn" | "commit" }>;
	threadId: string;
}) {
	const c = a.changes;
	if (!c) return null;
	const total = c.total ?? c.files.length;
	const seq = a.kind === "undo_turn" ? a.seq : undefined;
	const from: DetailsRow[] =
		a.kind === "undo_turn" && a.turn
			? [
					{
						id: "turn",
						group: "facts",
						icon: Clock3,
						label: `Changed in turn ${a.turn}`,
					},
				]
			: [];
	if (total > FILES_INLINE || c.files.length < total || !c.files.length)
		return (
			<ChangesRef
				changes={c}
				threadId={threadId}
				turn={seq}
				from={from}
				count={a.kind === "commit"}
			/>
		);
	return c.files.map((f) => (
		<Ref
			key={f.path}
			label={f.path}
			rows={[
				{
					id: "path",
					group: "facts",
					icon: FileDiff,
					mono: true,
					lines: 2,
					label: <span className="[overflow-wrap:anywhere]">{f.path}</span>,
				},
				...from,
			]}
			actions={<ViewChanges threadId={threadId} turn={seq} />}
			className="font-mono text-mono text-text-2 hover:text-text-1"
			testId="ask-action-file"
		>
			<FileDiff aria-hidden />
			<span className="max-w-44 truncate" data-full-text="">
				{baseName(f.path)}
			</span>
			<Lines add={f.additions} del={f.deletions} />
		</Ref>
	));
}

const APPROVE_ICON: Partial<Record<AskAction["kind"], LucideIcon>> = {
	auto_merge_on: Clock3,
	mark_ready: CircleCheck,
};

/**
 * An approval drawn from what it would do: the same card in the thread's dock and beside a
 * sidebar row. Every fact on it is one the host gave; an absent one is not drawn.
 */
export function AskActionCard({
	action: a,
	threadId,
	why,
	input,
	busy,
	variant = "primary",
	keys,
	wide,
	corner,
	onApprove,
	onDecline,
	declineLabel = "Decline",
	declineLeads,
	call,
	foot,
	testIds,
}: {
	action: AskAction;
	threadId: string;
	/** Why it asked, on the action's mark. */
	why?: string | null;
	/** What the agent sent, word for word, under the reason. */
	input?: string | null;
	busy: boolean;
	variant?: "primary" | "secondary";
	/** The keys its host answers by. */
	keys: AnswerKeys;
	/** Characters one line of the heading holds on a wide screen. */
	wide: number;
	/** The host's own controls at the top right: the dock's pager and fold. */
	corner?: ReactNode;
	/** Absent when this ask takes no once-only yes. */
	onApprove?: () => void;
	onDecline: () => void;
	/** Decline's name when more goes with it. */
	declineLabel?: string;
	/** Decline takes the typed words with it, so it is the button that leads. */
	declineLeads?: boolean;
	/** An agent's own command, word for word, under what it does. */
	call?: ReactNode;
	/** Under the buttons. */
	foot?: ReactNode;
	testIds: { approve: string; decline: string };
}) {
	const [Icon, tone] = ICON[a.kind];
	const mark = <Icon className={cn("size-4 stroke-[1.75]", tone)} />;
	return (
		<section
			aria-label={askActionTitle(a)}
			className="flex min-w-0 flex-col gap-2 touch:gap-0.5"
			data-testid="ask-action"
			data-action={a.kind}
		>
			<header className="flex min-w-0 items-center gap-2 max-[280px]:flex-wrap max-[280px]:gap-y-0">
				{why || input ? (
					<Ref
						label={why || "What the agent sent"}
						rows={[
							...(why
								? [
										{
											id: "why",
											group: "facts",
											lines: 2,
											label: why,
										} satisfies DetailsRow,
									]
								: []),
							...(input
								? [
										{
											id: "input",
											group: "facts",
											label: "",
											control: (
												<code
													className="block max-h-36 overflow-y-auto whitespace-pre-wrap font-mono text-meta [overflow-wrap:anywhere]"
													data-testid="ask-action-input"
												>
													{input}
												</code>
											),
										} satisfies DetailsRow,
									]
								: []),
						]}
						// The mark stays where it was: the press area reaches into the card's own margin.
						className="-mx-1 w-6 shrink-0 justify-center px-0 touch:-mx-3.5 touch:w-11 max-[280px]:hidden [&_svg]:size-4"
						testId="ask-action-why"
					>
						{mark}
					</Ref>
				) : (
					<span aria-hidden className="shrink-0 max-[280px]:hidden">
						{mark}
					</span>
				)}
				<AskFold
					text={actionHeading(a)}
					wide={wide}
					className="max-[280px]:flex-1"
				>
					<strong
						dir="auto"
						className="block text-title font-semibold text-text-1 [overflow-wrap:anywhere] max-[280px]:line-clamp-2 max-[280px]:text-body"
						data-testid="ask-action-title"
						{...fact("cause")}
					>
						{actionHeading(a)}
					</strong>
				</AskFold>
				{isRequest(a) && <RequestRef a={a} />}
				{corner && (
					<span className="ml-auto shrink-0 max-[280px]:-mr-2 max-[280px]:[&_button]:min-w-8!">
						{corner}
					</span>
				)}
			</header>
			{call}
			<div
				className={cn(
					"flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 touch:gap-y-0",
					// The dock's card has a height to keep to; a sidebar row's does not. On a phone the
					// buttons alone hold their place, so they never cover what they answer.
					corner && cn(ASK_ANSWERS, "max-sm:contents"),
				)}
			>
				<div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 touch:gap-y-0">
					{a.kind === "undo_turn" ? (
						<Files a={a} threadId={threadId} />
					) : a.kind === "commit" ? (
						<>
							{a.head && (
								<BranchRef
									name={a.head}
									label={`On ${a.head}`}
									rows={[]}
									actions={<CopyFact text={a.head}>Copy name</CopyFact>}
									testId="ask-action-head"
								/>
							)}
							<Files a={a} threadId={threadId} />
						</>
					) : (
						<>
							<Flow a={a} />
							{"deletesBranch" in a && a.deletesBranch && (
								<span
									className="inline-flex min-w-0 items-center gap-1 px-1.5 text-meta text-text-2"
									data-testid="ask-action-deletes"
								>
									<Trash2
										aria-hidden
										className="size-3.5 shrink-0 text-text-3"
									/>
									Deletes the branch
								</span>
							)}
							<ChangesRef changes={a.changes} threadId={threadId} />
						</>
					)}
				</div>
				<AskAnswers
					busy={busy}
					className={corner ? MAX_SM_ANSWERS : undefined}
					keys={keys}
					decline={{
						label: declineLabel,
						run: onDecline,
						testId: testIds.decline,
						leads: declineLeads,
					}}
					approve={
						onApprove && {
							label: actionButton(a),
							says: askActionTitle(a),
							icon: APPROVE_ICON[a.kind] ?? Icon,
							variant: isRisky(a) ? "danger" : variant,
							run: onApprove,
							testId: testIds.approve,
						}
					}
				/>
			</div>
			{foot}
		</section>
	);
}
