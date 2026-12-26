// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AccessLevel } from "@prismalens/config/harness";
import type {
	AskAnswer,
	AskQuestion,
	CanonicalEvent,
	ElicitField,
	PendingAsk,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	CircleSlash,
} from "lucide-react";
import {
	type FormEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { Mark } from "@/components/kit/Mark";
import { markLook, reachOf } from "@/components/kit/marks";
import { OptionMark } from "@/components/kit/OptionMark";
import { Surface } from "@/components/kit/Surface";
import { AskActionCard } from "@/components/shared/AskActionCard";
import { AskAnswers } from "@/components/shared/AskAnswers";
import {
	AlwaysAllow,
	ASK_ANSWERS,
	AskCommand,
	AskContext,
} from "@/components/shared/AskCommand";
import { AskFold } from "@/components/shared/AskFold";
import { Hint } from "@/components/shared/Hint";
import { Kbd } from "@/components/shell/RowAsk";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useAskKeys } from "@/hooks/use-ask-keys";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import { useKnownAction } from "@/hooks/use-known-action";
import { useOperator } from "@/hooks/use-operator";
import {
	useAnswerAsk,
	useAnswerSecret,
} from "@/lib/api/hooks/use-investigations-orpc";
import { useAskError } from "@/lib/ask-errors";
import {
	allowanceAnchor,
	askSubject,
	declineLabel,
	exactInput,
	OWN_ANSWER_HINT,
	onceOffered,
	skippable,
	titleIsCommand,
	whyAsked,
} from "@/lib/ask-lines";
import { setAskPicks, useAskPicks } from "@/lib/ask-picks";
import { askRefusal } from "@/lib/ask-refusal";
import { formatClock, formatDateTimeUtc } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import { takesKeys } from "@/lib/takes-keys";
import { toolTitle } from "@/lib/tool-title";
import { cn } from "@/lib/utils";
import type { AutoDecision } from "./decided";
import {
	useAskDock,
	useAskWaiting,
	useBoxEmpty,
	useDeclineWithWords,
	useDockVariant,
} from "./dock-lead";
import { chosenWords, type HeldAsk } from "./held-ask";

export { type AutoDecision, decidedForYou, docksHere } from "./decided";

const DECIDED_WHY: Record<AutoDecision["why"], string> = {
	mode: "Approved without asking: the thread's mode allows it",
	rule: "Approved without asking: you always allow it",
	"mode-kept": "Blocked: the thread stays in its mode",
	unattended: "Blocked: nobody was watching this run",
};

/** The list shows this many; the counts cover them all. */
const DECIDED_SHOWN = 20;

/**
 * Calls the run's mode decided without asking (#1101): one quiet row of
 * approved and blocked counts, opening to the calls, newest first.
 */
export function DecidedList({
	decided,
	open: openAtFirst = false,
}: {
	decided: readonly AutoDecision[];
	/** Open on first draw: the design gallery's frame. */
	open?: boolean;
}) {
	const [open, setOpen] = useState(openAtFirst);
	if (!decided.length) return null;
	const approved = decided.filter((d) => d.outcome === "approved").length;
	const blocked = decided.length - approved;
	const ruled = new Set(decided.flatMap((d) => d.allowanceId ?? []));
	const [rule] = ruled.size === 1 ? ruled : [];
	const counts = [
		{ state: "approved", n: approved, word: `${approved} approved for you` },
		{ state: "blocked", n: blocked, word: `${blocked} blocked` },
	].filter((c) => c.n > 0);
	return (
		<section
			aria-label="Decided for you"
			className="flex min-w-0 flex-col gap-0.5"
			data-testid="decided"
		>
			<div className="flex flex-wrap items-center gap-x-1.5">
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((o) => !o)}
					className="inline-flex min-h-6 w-fit items-center gap-2 rounded-control px-1 text-meta text-text-3 outline-none hover:bg-surface-3 hover:text-text-2 focus-visible:ring-2 focus-visible:ring-accent"
					data-testid="decided-toggle"
				>
					{counts.map((c) => {
						const look = markLook("decided", c.state);
						return (
							<span
								key={c.state}
								className="inline-flex items-center gap-1 tabular-nums"
								data-state={c.state}
								data-testid={`decided-${c.state}`}
							>
								<look.icon
									aria-hidden
									className={cn("size-3.5 stroke-[1.75]", look.className)}
								/>
								{c.word}
							</span>
						);
					})}
					<ChevronDown
						aria-hidden
						className={cn("size-3 transition-transform", open && "rotate-180")}
					/>
				</button>
				{ruled.size > 0 && (
					<Link
						to="/settings"
						search={{ tab: "permissions" }}
						hash={rule && allowanceAnchor(rule)}
						className="inline-flex min-h-6 items-center rounded-control px-1 text-meta text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent touch:min-h-11"
						data-testid="decided-rules"
					>
						Always allowed
					</Link>
				)}
			</div>
			{open && (
				<ul className="flex min-w-0 flex-col" data-testid="decided-list">
					{decided.slice(0, DECIDED_SHOWN).map((d) => {
						const reach = reachOf(d.toolKind);
						return (
							<Surface
								key={d.key}
								id="decision"
								ctx={{ title: d.title, facts: {} }}
							>
								<li
									className="flex min-h-6 min-w-0 items-center gap-2 px-1 text-meta"
									data-testid="decided-row"
									data-outcome={d.outcome}
								>
									<Mark
										id="decided"
										state={d.outcome}
										word={DECIDED_WHY[d.why]}
									/>
									{d.toolKind && (
										<Mark id="reach" state={reach.state} word={reach.word} />
									)}
									{d.allowanceId ? (
										<Hint label="Open this rule in Settings">
											<Link
												to="/settings"
												search={{ tab: "permissions" }}
												hash={allowanceAnchor(d.allowanceId)}
												className="min-w-0 flex-1 truncate rounded-sm font-mono text-accent outline-none focus-visible:ring-2 focus-visible:ring-accent"
												data-testid="decided-rule"
											>
												{d.title}
											</Link>
										</Hint>
									) : (
										<span className="min-w-0 flex-1 truncate font-mono text-text-2">
											{d.title}
										</span>
									)}
									<Hint label={formatDateTimeUtc(d.at)}>
										<time
											className="shrink-0 text-text-3 tabular-nums"
											dateTime={d.at}
										>
											{formatClock(d.at)}
										</time>
									</Hint>
								</li>
							</Surface>
						);
					})}
				</ul>
			)}
		</section>
	);
}

const who = (a: PendingAsk, agent: string) =>
	a.source.kind === "subagent" ? a.source.title : agent;

const field =
	"h-8 w-full rounded-control bg-surface-4 px-2.5 text-body text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

/** What a folded dock holds: "1 approval waits", "2 requests wait". */
function waitingWords(list: readonly PendingAsk[]): string {
	const one = list.every((a) => a.kind === "permission")
		? "approval"
		: list.every((a) => a.kind === "question")
			? "question"
			: "request";
	return list.length === 1 ? `1 ${one} waits` : `${list.length} ${one}s wait`;
}

/** A press or a key that lands as a card takes another's place was meant for the one before. */
const SWAP_MS = 400;

/** What was chosen, where the answered card's buttons were. */
function Chosen({ held: { ask, answer } }: { held: HeldAsk }) {
	const no =
		answer.kind === "decline" ||
		(answer.kind === "permission" && answer.decision === "deny");
	const look =
		answer.kind === "permission"
			? markLook("outcome", no ? "denied" : "approved")
			: no
				? { icon: CircleSlash, className: "text-text-3" }
				: markLook("answer", "delivered");
	return (
		<p
			role="status"
			className="absolute right-2 bottom-1.5 flex h-7 items-center gap-1.5 bg-surface-2 pl-2 text-body text-text-1 max-md:h-11"
			data-testid="ask-dock-chosen"
		>
			<look.icon
				aria-hidden
				className={cn("size-4 shrink-0 stroke-[1.75]", look.className)}
			/>
			{chosenWords(ask, answer)}
		</p>
	);
}

/**
 * The agent's open asks, docked at the box (#1024): one card at a time, oldest first,
 * paged "1 of 3". Esc hides the cards and returns to the draft; nothing is answered.
 */
export function AskDock({
	asks,
	held = null,
	threadId,
	agent,
	harness = null,
	project = null,
	focusAskId,
	ended = false,
	accessLevel = null,
	hostOnlyRun,
	onHost: onHostFixed,
	onShown,
}: {
	/** The ask on screen, null while folded: words typed in the box answer that one. */
	onShown?: (askId: string | null) => void;
	/** The run is not live: only a PrismaLens tool's ask still takes an answer (#1101 cat 8 item 5). */
	ended?: boolean;
	/** The thread's mode, shown on the card (#1101 cat 8 item 7). */
	accessLevel?: AccessLevel | null;
	asks: readonly PendingAsk[];
	/** The ask answered last, keeping its place dimmed while none is open. */
	held?: HeldAsk | null;
	threadId: string;
	agent: string;
	/** The agent's id, for its mark beside its own words. */
	harness?: string | null;
	/** The thread's project by name, where an always counts. */
	project?: string | null;
	/** `?ask=<id>`: the card a link or push landed on. */
	focusAskId?: string | null;
	/** A run PrismaLens started: only the host answers its asks. */
	hostOnlyRun?: boolean;
	/** Fixtures only: whether this browser is the host, in place of asking the API. */
	onHost?: boolean;
}) {
	const list = held
		? [held.ask]
		: [...asks].sort((a, b) => a.openedAt.localeCompare(b.openedAt));
	// The host's own session may answer an ask only it can; any other browser is pointed there.
	const operator = useOperator();
	const onHost = onHostFixed ?? operator.managesPairing;
	const [at, setAt] = useState(0);
	const [hidden, setHidden] = useState(false);
	const focusAt = focusAskId
		? list.findIndex((a) => a.askId === focusAskId)
		: -1;
	useEffect(() => {
		if (focusAt < 0) return;
		setAt(focusAt);
		setHidden(false);
	}, [focusAt]);
	const i = Math.min(at, list.length - 1);
	const ask = list[i];
	// An answered card leaves with its focused button: focus goes to the next card itself, never
	// its first button, so a second Enter answers nothing; with none left, to the message box.
	const inside = useRef(false);
	const shown = hidden ? null : (ask?.askId ?? null);
	const open = held ? null : shown;
	const [armed, setArmed] = useState(shown);
	const ready = armed === shown;
	useEffect(() => {
		const t = setTimeout(() => setArmed(shown), SWAP_MS);
		return () => clearTimeout(t);
	}, [shown]);
	const page = (n: number) => {
		setAt(n);
		setArmed(list[n]?.askId ?? null);
	};
	useAskDock(
		shown !== null,
		held ? held.release : () => setHidden(true),
		!!held,
	);
	const tellShown = useRef(onShown);
	tellShown.current = onShown;
	useEffect(() => {
		// Until then, words sent from the box are a message, as they were when typed.
		tellShown.current?.(ready ? open : null);
	}, [open, ready]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: it runs as each card leaves.
	useEffect(
		() => () => {
			if (!inside.current || matchMedia("(pointer: coarse)").matches) return;
			setTimeout(() => {
				const at = document.activeElement;
				if (at !== document.body && !at?.closest("[inert]")) return;
				document
					.querySelector<HTMLElement>(
						'[data-testid="ask-dock"]:not([inert]), [data-testid="thread-page"] .ProseMirror[contenteditable="true"]',
					)
					?.focus({ preventScroll: true });
			});
		},
		[open],
	);
	if (!ask) return null;
	const refusal = askRefusal(ask, onHost, hostOnlyRun);
	const why = whyAsked(ask, accessLevel);
	const subject = askSubject(ask);
	const reach =
		ask.kind === "permission" && ask.permission?.toolKind
			? reachOf(ask.permission.toolKind)
			: null;
	const inert = ended && ask.source.kind !== "tool";
	// Its own card says what it would do, so the title, the raw input and the rule give way to it.
	const action = inert ? undefined : ask.permission?.action;
	const corner = (
		<span className="flex shrink-0 items-center gap-0.5 text-meta text-text-3">
			{list.length > 1 && (
				<>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Previous ask"
						disabled={i === 0}
						onClick={() => page(i - 1)}
					>
						<ChevronLeft />
					</Button>
					<span className="tabular-nums" data-testid="ask-dock-page">
						{i + 1}/{list.length}
					</span>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Next ask"
						disabled={i === list.length - 1}
						onClick={() => page(i + 1)}
					>
						<ChevronRight />
					</Button>
				</>
			)}
			<Hint label="Fold for now (Esc)">
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Fold for now"
					onClick={() => setHidden(true)}
					data-testid="ask-dock-reply"
				>
					<ChevronDown />
				</Button>
			</Hint>
		</span>
	);
	// The exact command or path: never an Approve without it (#1101 cat 8 item 2).
	const what = subject && (
		<div className="flex w-full min-w-0 items-start gap-2">
			{reach && (
				<Mark
					id="reach"
					state={reach.state}
					word={reach.word}
					className="mt-1.5 h-4 items-center max-md:hidden"
					testId="ask-dock-reach"
				/>
			)}
			<AskCommand
				key={ask.askId}
				ask={ask}
				wide={64}
				testId="ask-dock-subject"
			/>
		</div>
	);
	const context = !inert && ask.kind === "permission" && (
		<AskContext ask={ask} agent={harness} project={project} branch={!action} />
	);
	const bare = titleIsCommand(ask);
	if (hidden)
		return (
			<div
				className="flex items-center gap-2 text-meta text-text-2"
				data-testid="ask-dock-hidden"
			>
				{waitingWords(list)}
				<Button variant="text" size="sm" onClick={() => setHidden(false)}>
					Show
				</Button>
			</div>
		);
	const card = (
		// The buttons' 44px press areas reach past the last row: the padding holds them, so a card
		// that fits never scrolls.
		// biome-ignore lint/a11y/noStaticElementInteractions: Esc anywhere in the card returns to the draft.
		<section
			aria-label={`${who(ask, agent)} asks`}
			inert={!!held}
			aria-disabled={!ready || undefined}
			onClickCapture={(e) => {
				if (ready) return;
				e.preventDefault();
				e.stopPropagation();
			}}
			className={cn(
				"flex max-h-[50dvh] flex-col gap-1.5 overflow-x-hidden overflow-y-auto rounded-control px-2 py-1.5 outline-none short:max-h-[48dvh] focus-visible:ring-2 focus-visible:ring-accent max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_input]:h-11",
				held &&
					"opacity-50 transition-opacity [&_[data-ask-answers]]:invisible",
			)}
			data-testid="ask-dock"
			data-kind={ask.kind}
			data-ask-id={ask.askId}
			tabIndex={-1}
			onFocus={() => {
				inside.current = true;
			}}
			onBlur={(e) => {
				const to = e.relatedTarget as Node | null;
				if (to && !e.currentTarget.contains(to)) inside.current = false;
			}}
			onKeyDown={(e) => {
				// A popover of the card takes its own Escape first.
				if (e.key === "Escape" && !e.defaultPrevented) {
					e.stopPropagation();
					setHidden(true);
				}
			}}
		>
			{action ? (
				ask.source.kind === "subagent" && (
					<p className="text-meta text-text-3" data-testid="ask-dock-who">
						{who(ask, agent)}
					</p>
				)
			) : (
				<>
					{/* The ask is the box's top line (#1105): its words, then ?, the pager and hide. */}
					{bare && ask.source.kind === "subagent" && (
						<p className="text-meta text-text-3" data-testid="ask-dock-who">
							{who(ask, agent)}
						</p>
					)}
					<header className="flex items-start gap-2">
						{bare ? (
							what
						) : (
							<AskFold
								key={ask.askId}
								text={ask.title}
								wide={84}
								className="flex-1"
							>
								<p
									className="min-w-0 pt-0.5 text-body text-text-1 [overflow-wrap:anywhere]"
									data-testid="ask-dock-title"
								>
									{ask.source.kind === "subagent" && (
										<span className="text-text-3" data-testid="ask-dock-who">
											{who(ask, agent)} ·{" "}
										</span>
									)}
									{toolTitle(ask.title)}
								</p>
							</AskFold>
						)}
						{corner}
					</header>
					{!bare && what}
					{context}
					{!inert && why && (
						// Why it asked, in view, not behind a hover (#1101 cat 8 item 6).
						<p className="text-meta text-text-3" data-testid="ask-dock-why">
							{why}
						</p>
					)}
				</>
			)}
			{inert ? (
				<p className="text-meta text-text-2" data-testid="ask-dock-ended">
					Ended with its run; nothing to answer
				</p>
			) : (
				<>
					{refusal && (
						<div
							role="note"
							className="flex flex-col gap-0.5 rounded-control bg-surface-3 px-2.5 py-1.5"
							data-testid="ask-dock-host"
						>
							<p className="text-meta text-text-1">{refusal.text}</p>
						</div>
					)}
					{/* Refused, the buttons stay in view and inert, so the card shows what it asks of the host. */}
					<AskBody
						key={ask.askId}
						ask={ask}
						threadId={threadId}
						locked={!!refusal || !!held}
						ready={ready}
						corner={corner}
						why={why}
						harness={harness}
						project={project}
					/>
				</>
			)}
		</section>
	);
	return (
		<div className="relative -mx-2 -my-1.5">
			{card}
			{held && <Chosen held={held} />}
		</div>
	);
}

/** One question with one pick: a tap on an option answers it. */
function singlePick(questions: readonly AskQuestion[]): boolean {
	return questions.length === 1 && !questions[0]?.multiSelect;
}

function AskBody({
	ask,
	threadId,
	locked = false,
	ready,
	corner,
	why,
	harness,
	project,
}: {
	ask: PendingAsk;
	threadId: string;
	harness: string | null;
	project: string | null;
	locked?: boolean;
	/** False in the card's first moment in another's place: its keys do nothing yet. */
	ready: boolean;
	/** The dock's pager and fold, for a card that draws its own heading. */
	corner: ReactNode;
	why: string | null;
}) {
	const answer = useAnswerAsk();
	const secret = useAnswerSecret();
	const [secretError, setSecretError] = useState<string | null>(null);
	const error = useAskError(ask.askId) ?? secretError;
	const busy = locked || answer.isPending || secret.isPending;
	// A lone single-select question answers on a tap: it has no one action to lead with.
	useAskWaiting(
		!locked && !(ask.kind === "question" && singlePick(ask.questions ?? [])),
	);
	const send = (a: AskAnswer) =>
		answer.mutate({ id: threadId, askId: ask.askId, answer: a });
	let body: ReactNode = null;
	if (ask.kind === "permission")
		body = (
			<Approval
				ask={ask}
				busy={busy}
				ready={ready}
				onAnswer={send}
				corner={corner}
				why={why}
				harness={harness}
				project={project}
			/>
		);
	else if (ask.kind === "question" && ask.questions)
		body = (
			<Questions
				askId={ask.askId}
				title={ask.title}
				skips={skippable(ask)}
				questions={ask.questions}
				busy={busy}
				ready={ready}
				onAnswer={send}
			/>
		);
	else if (ask.kind === "input" && ask.input)
		body = (
			<InputForm
				fields={ask.input.schema.properties}
				required={ask.input.schema.required ?? []}
				busy={busy}
				onAnswer={send}
			/>
		);
	else if (ask.kind === "secret")
		body = (
			<SecretForm
				busy={busy}
				onSecret={(value) => {
					setSecretError(null);
					secret.mutate(
						{ id: threadId, requestId: ask.askId, value },
						{ onError: (e) => setSecretError(getErrorMessage(e)) },
					);
				}}
			/>
		);
	return (
		<>
			{body}
			{error && (
				<p className="text-meta text-danger" role="alert">
					{error}
				</p>
			)}
		</>
	);
}

const KEYS = { approve: "Alt+Y", decline: "Alt+N" };

function Approval({
	ask,
	busy,
	ready,
	onAnswer,
	corner,
	why,
	harness,
	project,
}: {
	ask: PendingAsk;
	busy: boolean;
	ready: boolean;
	onAnswer: (a: AskAnswer) => void;
	corner: ReactNode;
	why: string | null;
	harness: string | null;
	project: string | null;
}) {
	const plan = ask.permission?.variant === "plan";
	const once = onceOffered(ask);
	const approve = once
		? () => onAnswer({ kind: "permission", decision: "approve", scope: "once" })
		: undefined;
	const withWords = useDeclineWithWords();
	const words = busy ? null : withWords;
	const no = plan ? "Keep planning" : declineLabel(!!words);
	const decline = () =>
		words
			? words(ask.askId)
			: onAnswer({ kind: "permission", decision: "deny" });
	useAskKeys(!busy, {
		approve: () => ready && approve?.(),
		decline: () => ready && decline(),
	});
	const always = (
		<AlwaysAllow
			ask={ask}
			inProject={!!project}
			busy={busy}
			onAlways={() =>
				onAnswer({ kind: "permission", decision: "approve", scope: "always" })
			}
			testId="ask-dock-always"
		/>
	);
	const variant = useDockVariant("ask");
	const action = useKnownAction(ask);
	if (action)
		return (
			<AskActionCard
				action={action}
				threadId={ask.threadId}
				why={why}
				wide={70}
				input={ask.source.kind === "tool" ? exactInput(ask) : null}
				busy={busy}
				variant={variant}
				keys={KEYS}
				corner={corner}
				onApprove={approve}
				onDecline={decline}
				declineLabel={no}
				declineLeads={!!words}
				call={
					ask.source.kind !== "tool" && (
						<>
							<AskCommand
								ask={ask}
								wide={70}
								summary={false}
								testId="ask-dock-subject"
							/>
							<AskContext
								ask={ask}
								agent={harness}
								project={project}
								branch={false}
							/>
						</>
					)
				}
				foot={always}
				testIds={{ approve: "ask-dock-allow", decline: "ask-dock-deny" }}
			/>
		);
	return (
		<>
			<div className={cn("flex", ASK_ANSWERS)}>
				<AskAnswers
					busy={busy}
					keys={KEYS}
					decline={{
						label: no,
						run: decline,
						testId: "ask-dock-deny",
						leads: !!words,
					}}
					approve={
						approve && {
							label: "Approve",
							variant,
							run: approve,
							testId: "ask-dock-allow",
						}
					}
				/>
			</div>
			{always}
		</>
	);
}

type Picks = Record<string, { options: string[]; other: string | null }>;

function Questions({
	askId,
	title,
	skips,
	questions,
	busy,
	ready,
	onAnswer,
}: {
	askId: string;
	/** What the card's heading already says. */
	title: string;
	skips: boolean;
	questions: AskQuestion[];
	busy: boolean;
	ready: boolean;
	onAnswer: (a: AskAnswer) => void;
}) {
	const variant = useDockVariant("ask");
	const boxEmpty = useBoxEmpty();
	const [own, setPicks] = useState<Picks>({});
	// A lone question shares its ticks with the list's rows, so one request never holds two answers.
	const shared = useAskPicks(askId);
	const lone = questions.length === 1 ? questions[0] : undefined;
	const picks: Picks = lone
		? {
				[lone.id]: { options: [...shared], other: own[lone.id]?.other ?? null },
			}
		: own;
	const toggle = (q: AskQuestion, id: string) => {
		if (lone)
			return setAskPicks(
				askId,
				shared.includes(id) ? shared.filter((o) => o !== id) : [...shared, id],
			);
		setPicks((p) => {
			const now = p[q.id] ?? { options: [], other: null };
			const options = q.multiSelect
				? now.options.includes(id)
					? now.options.filter((o) => o !== id)
					: [...now.options, id]
				: [id];
			return {
				...p,
				[q.id]: { options, other: q.multiSelect ? now.other : null },
			};
		});
	};
	const single = singlePick(questions);
	const submit = (p: Picks) =>
		onAnswer({
			kind: "question",
			answers: Object.fromEntries(
				questions.map((q) => {
					const a = p[q.id] ?? { options: [], other: null };
					return [
						q.id,
						{
							options: a.options,
							...(a.other?.trim() ? { other: a.other.trim() } : {}),
						},
					];
				}),
			),
		});
	const said = (q: AskQuestion) =>
		(picks[q.id]?.options.length ?? 0) > 0 || !!picks[q.id]?.other?.trim();
	const complete = questions.every((q) => !q.required || said(q));
	// Keys 1 to 9 pick a lone question's options, from the empty message box too: a key on show works
	// from where the person is. In any other field, or a box with words, a digit is text.
	useEffect(() => {
		const q = questions[0];
		if (!q) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
			const inBox =
				!!lone &&
				boxEmpty &&
				!!(e.target as Element).closest?.('[data-testid="composer-editor"]');
			if (takesKeys(e.target) && !inBox) return;
			// Enter on another thread's row opens that thread.
			const elsewhere = (e.target as Element).closest?.(
				"a:not([aria-current]),button,[role=dialog]",
			);
			if (
				e.key === "Enter" &&
				lone &&
				!single &&
				shared.length > 0 &&
				!busy &&
				!elsewhere
			) {
				e.preventDefault();
				if (ready && !e.repeat) submit(picks);
				return;
			}
			const n = Number(e.key);
			const opt = Number.isInteger(n) && n >= 1 ? q.options[n - 1] : undefined;
			if (!opt || busy) return;
			e.preventDefault();
			if (!ready || e.repeat) return;
			if (single) submit({ [q.id]: { options: [opt.id], other: null } });
			else toggle(q, opt.id);
		};
		return listenKeys(onKey, { target: document });
	});
	return (
		<div className="flex flex-col gap-1.5">
			{questions.map((q) => (
				<fieldset
					key={q.id}
					className="flex min-w-0 flex-col gap-0.5"
					aria-label={q.prompt}
					data-testid="ask-dock-question"
				>
					{questions.length > 1 && q.prompt !== title && (
						<legend className="text-meta text-text-2">
							<AskFold text={q.prompt} wide={84}>
								{q.prompt}
							</AskFold>
						</legend>
					)}
					{q.options.map((o, n) => {
						const on = picks[q.id]?.options.includes(o.id) ?? false;
						return (
							<button
								key={o.id}
								type="button"
								disabled={busy}
								aria-pressed={on}
								onClick={() =>
									single
										? submit({ [q.id]: { options: [o.id], other: null } })
										: toggle(q, o.id)
								}
								aria-keyshortcuts={n < 9 ? String(n + 1) : undefined}
								className={cn(
									"flex min-h-7 items-center gap-2 rounded-control px-1.5 py-0.5 text-left text-body text-text-1 hover:bg-surface-4 active:bg-surface-4",
									on && "bg-surface-4",
								)}
								data-testid="ask-dock-option"
							>
								<OptionMark on={on} many={q.multiSelect ?? false} />
								<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
									{o.label}{" "}
									{o.description && (
										<span className="ml-1 text-meta text-text-3">
											{o.description}
										</span>
									)}
								</span>
								{questions.length === 1 && n < 9 && (
									<Kbd className="max-md:hidden">{String(n + 1)}</Kbd>
								)}
							</button>
						);
					})}
					{/* A typed answer goes in the box itself; Send answers this question (#1105). */}
					{q.allowOther && questions.length > 1 && (
						<input
							aria-label={`Your own answer to: ${q.prompt}`}
							placeholder={OWN_ANSWER_HINT}
							className={field}
							value={picks[q.id]?.other ?? ""}
							onChange={(e) =>
								setPicks((p) => ({
									...p,
									[q.id]: {
										options: q.multiSelect ? (p[q.id]?.options ?? []) : [],
										other: e.target.value,
									},
								}))
							}
							data-testid="ask-dock-other"
						/>
					)}
				</fieldset>
			))}
			<div
				className={cn(
					"flex items-center justify-end gap-1.5 empty:hidden",
					ASK_ANSWERS,
				)}
				data-ask-answers
			>
				{skips && (
					<Skip busy={busy} onSkip={() => onAnswer({ kind: "decline" })}>
						Skip
					</Skip>
				)}
				{!single && (
					<Button
						variant={variant}
						disabled={busy || !complete}
						onClick={() => submit(picks)}
						data-testid="ask-dock-submit"
					>
						Send
					</Button>
				)}
			</div>
		</div>
	);
}

/** The way past an ask without an answer: Skip where the agent goes on without one, else Decline. */
function Skip({
	busy,
	onSkip,
	children,
}: {
	busy: boolean;
	onSkip: () => void;
	children: string;
}) {
	return (
		<Button
			variant="text"
			size="sm"
			disabled={busy}
			onClick={onSkip}
			data-testid="ask-dock-decline"
		>
			{children}
		</Button>
	);
}

function InputForm({
	fields,
	required,
	busy,
	onAnswer,
}: {
	fields: Record<string, ElicitField>;
	required: string[];
	busy: boolean;
	onAnswer: (a: AskAnswer) => void;
}) {
	const variant = useDockVariant("ask");
	const [values, setValues] = useState<
		Record<string, string | number | boolean>
	>(() =>
		Object.fromEntries(
			Object.entries(fields).flatMap(([k, f]) =>
				f.default !== undefined ? [[k, f.default]] : [],
			),
		),
	);
	const onSubmit = (e: FormEvent) => {
		e.preventDefault();
		onAnswer({ kind: "input", values });
	};
	const set = (k: string, v: string | number | boolean) =>
		setValues((p) => ({ ...p, [k]: v }));
	return (
		<form
			className="flex flex-col gap-2"
			onSubmit={onSubmit}
			data-testid="ask-dock-form"
		>
			{Object.entries(fields).map(([k, f]) => (
				<label key={k} className="flex flex-col gap-1 text-meta text-text-2">
					{f.title ?? k}
					{f.type === "boolean" ? (
						<input
							type="checkbox"
							className="size-4"
							checked={values[k] === true}
							onChange={(e) => set(k, e.target.checked)}
						/>
					) : f.type === "string" && f.enum ? (
						<Select
							value={values[k] === undefined ? undefined : String(values[k])}
							onValueChange={(v) => set(k, v)}
						>
							<SelectTrigger aria-label={f.title ?? k}>
								<SelectValue placeholder="Choose" />
							</SelectTrigger>
							<SelectContent>
								{f.enum.map((v, n) => (
									<SelectItem key={v} value={v}>
										{f.enumNames?.[n] ?? v}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					) : (
						<input
							className={field}
							type={f.type === "string" ? "text" : "number"}
							required={required.includes(k)}
							value={String(values[k] ?? "")}
							onChange={(e) =>
								set(
									k,
									f.type === "string" ? e.target.value : Number(e.target.value),
								)
							}
						/>
					)}
					{f.description && (
						<span className="text-text-3">{f.description}</span>
					)}
				</label>
			))}
			<div
				className={cn("flex items-center justify-end gap-1.5", ASK_ANSWERS)}
				data-ask-answers
			>
				<Skip busy={busy} onSkip={() => onAnswer({ kind: "decline" })}>
					{required.length ? "Decline" : "Skip"}
				</Skip>
				<Button type="submit" variant={variant} disabled={busy}>
					Answer
				</Button>
			</div>
		</form>
	);
}

/** The value goes only to the write-only secrets route: never the draft, the transcript or a log. */
function SecretForm({
	busy,
	onSecret,
}: {
	busy: boolean;
	onSecret: (value: string) => void;
}) {
	const [value, setValue] = useState("");
	const variant = useDockVariant("ask");
	return (
		<form
			className="flex items-center gap-2"
			autoComplete="off"
			onSubmit={(e) => {
				e.preventDefault();
				if (!value) return;
				onSecret(value);
				setValue("");
			}}
		>
			<input
				type="password"
				aria-label="Secret"
				autoComplete="new-password"
				className={field}
				value={value}
				onChange={(e) => setValue(e.target.value)}
				data-testid="ask-dock-secret"
			/>
			<Button type="submit" variant={variant} disabled={busy || !value}>
				Give
			</Button>
		</form>
	);
}
