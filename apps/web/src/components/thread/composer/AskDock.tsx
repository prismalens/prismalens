// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AskAnswer,
	AskQuestion,
	ElicitField,
	PendingAsk,
} from "@prismalens/wire";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import {
	type FormEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { fact } from "@/components/kit/fact";
import { Mark } from "@/components/kit/Mark";
import { markLook, reachOf } from "@/components/kit/marks";
import { OptionMark } from "@/components/kit/OptionMark";
import { Surface } from "@/components/kit/Surface";
import { AskAnswers } from "@/components/shared/AskAnswers";
import { AskCommand, AskHeading, AskWho } from "@/components/shared/AskCommand";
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
import { useOperator } from "@/hooks/use-operator";
import {
	useAnswerAsk,
	useAnswerSecret,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { useAskError } from "@/lib/ask-errors";
import {
	askForm,
	dropWords,
	give,
	givenTo,
	goOn,
	goTo,
	isGiven,
	ownAnswerTo,
	useAskForm,
} from "@/lib/ask-form";
import { keep, readKept } from "@/lib/ask-kept";
import {
	allowanceAnchor,
	alwaysCovers,
	askHeading,
	askSubject,
	declineLabel,
	onceOffered,
} from "@/lib/ask-lines";
import { askPicks, setAskPicks, useAskPicks } from "@/lib/ask-picks";
import { askRefusal } from "@/lib/ask-refusal";
import { formatClock, formatDateTimeUtc } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import { takesKeys } from "@/lib/takes-keys";
import { cn } from "@/lib/utils";
import type { AutoDecision } from "./decided";
import {
	useAskWaiting,
	useDeclineWithWords,
	useDockVariant,
	useOwnAnswer,
} from "./dock-lead";

export { type AutoDecision, decidedForYou, docksHere } from "./decided";

const DECIDED_WHY: Record<AutoDecision["why"], string> = {
	mode: "Approved without asking: the thread's mode or a rule allows it",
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
	const counts = [
		{ state: "approved", n: approved, word: `${approved} approved` },
		{ state: "blocked", n: blocked, word: `${blocked} blocked` },
	].filter((c) => c.n > 0);
	const summary = `Decided for you: ${counts.map((c) => c.word).join(", ")}`;
	return (
		<section
			aria-label="Decided for you"
			className="flex min-w-0 flex-col gap-0.5"
			data-testid="decided"
		>
			<Hint label={summary} side="top">
				<button
					type="button"
					aria-expanded={open}
					aria-label={summary}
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
								{c.n}
							</span>
						);
					})}
					<ChevronDown
						aria-hidden
						className={cn("size-3 transition-transform", open && "rotate-180")}
					/>
				</button>
			</Hint>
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

/** A press or key this soon after a question took another's place was meant for that one. */
const SWAP_MS = 400;

/** Beside the card's own controls: one, or a pager with it. */
const CORNER_ROOM = "pr-10 max-md:pr-14";

/**
 * The agent's open asks, docked at the box (#1024): one card at a time, oldest first,
 * paged "1 of 3". Esc hides the cards and returns to the draft; nothing is answered.
 */
export function AskDock({
	asks,
	threadId,
	agent,
	project = null,
	focusAskId,
	ended = false,
	onHost: onHostFixed,
}: {
	/** The run is not live: only a PrismaLens tool's ask still takes an answer (#1101 cat 8 item 5). */
	ended?: boolean;
	asks: readonly PendingAsk[];
	threadId: string;
	agent: string;
	/** The thread's project by name, where an always counts. */
	project?: string | null;
	/** `?ask=<id>`: the card a link or push landed on. */
	focusAskId?: string | null;
	/** A run PrismaLens started: only the host answers its asks. */
	/** Fixtures only: whether this browser is the host, in place of asking the API. */
	onHost?: boolean;
}) {
	const list = [...asks].sort((a, b) => a.openedAt.localeCompare(b.openedAt));
	// The host's own session may answer an ask only it can; any other browser is pointed there.
	const operator = useOperator();
	const onHost = onHostFixed ?? operator.managesPairing;
	const [at, setAt] = useState(0);
	const [hidden, setHidden] = useState(false);
	const host = useHost();
	const sendQuestion = useRef<(() => void) | null>(null);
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
	const shown = hidden ? null : ask?.askId;
	// biome-ignore lint/correctness/useExhaustiveDependencies: it runs as each card leaves.
	useEffect(
		() => () => {
			if (!inside.current || matchMedia("(pointer: coarse)").matches) return;
			setTimeout(() => {
				if (document.activeElement !== document.body) return;
				document
					.querySelector<HTMLElement>(
						'[data-testid="ask-dock"], [data-testid="thread-page"] .ProseMirror[contenteditable="true"]',
					)
					?.focus({ preventScroll: true });
			});
		},
		[shown],
	);
	const inert = ended && ask?.source.kind !== "tool";
	const refusal = ask && askRefusal(ask, onHost);
	const form = useAskForm(ask?.askId);
	const ownQ =
		ask && !hidden && !inert && !refusal ? ownAnswerTo(ask, form.step) : null;
	useOwnAnswer(
		ask && ownQ
			? {
					key: `${ask.askId} ${ownQ.id} ${form.reads}`,
					words: () => givenTo(host, ask, ownQ).other,
					onWords: (other) => {
						give(host, ask.askId, ownQ.id, { other });
						// One pick and words of your own never stand together.
						if (!other.trim() || ownQ.multiSelect) return;
						if (ask.questions?.length === 1) setAskPicks(host, ask.askId, []);
						else give(host, ask.askId, ownQ.id, { options: [] });
					},
					onSend: () => sendQuestion.current?.(),
				}
			: null,
	);
	if (!ask) return null;
	const subject = askSubject(ask);
	const corner = (
		<span className="flex shrink-0 items-center gap-0.5 text-meta text-text-3">
			{list.length > 1 && (
				<>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Previous ask"
						disabled={i === 0}
						onClick={() => setAt(i - 1)}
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
						onClick={() => setAt(i + 1)}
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
	const heading = askHeading(ask);
	const prompts = ask.questions?.map((q) => q.prompt) ?? [];
	// Titled by one of its own questions: each then carries its heading along.
	const slides = !inert && prompts.length > 1 && prompts.includes(ask.title);
	// The exact command or path: never an Approve without it (#1101 cat 8 item 2).
	const what = subject && (
		<div className="min-w-0" {...fact("cause")}>
			<AskCommand ask={ask} wide={64} testId="ask-dock-subject" />
		</div>
	);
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
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Esc anywhere in the card returns to the draft.
		<section
			aria-label={`${who(ask, agent)} asks`}
			className="flex flex-col gap-1.5 rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_input]:h-11"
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
			<AskWho ask={ask} />
			{/* The ask is the box's top line (#1105): its words, then the pager and fold. */}
			{!slides && (
				<header className="flex items-start gap-2">
					{heading ? (
						<AskHeading
							ask={ask}
							wide={84}
							className="flex-1"
							testId="ask-dock-title"
						/>
					) : (
						what
					)}
					{corner}
				</header>
			)}
			{heading && what}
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
						project={project}
						locked={!!refusal}
						corner={slides ? corner : undefined}
						sendRef={sendQuestion}
					/>
				</>
			)}
		</section>
	);
}

/** One question with one pick: a tap on an option answers it. */
function singlePick(questions: readonly AskQuestion[]): boolean {
	return questions.length === 1 && !questions[0]?.multiSelect;
}

function AskBody({
	ask,
	threadId,
	project,
	locked = false,
	corner,
	sendRef,
}: {
	ask: PendingAsk;
	threadId: string;
	project: string | null;
	locked?: boolean;
	corner?: ReactNode;
	sendRef: RefObject<(() => void) | null>;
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
		body = <Approval ask={ask} project={project} busy={busy} onAnswer={send} />;
	else if (ask.kind === "question" && ask.questions)
		body = (
			<Questions
				ask={ask}
				corner={corner}
				sendRef={sendRef}
				busy={busy}
				onAnswer={send}
			/>
		);
	else if (ask.kind === "input" && ask.input)
		body = (
			<InputForm
				askId={ask.askId}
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
	const skip =
		ask.kind === "input" ? (
			<Button
				variant="text"
				size="sm"
				disabled={busy}
				onClick={() => send({ kind: "decline" })}
				data-testid="ask-dock-decline"
			>
				Skip
			</Button>
		) : null;
	return (
		<>
			<div className="flex flex-wrap items-end justify-between gap-x-2 gap-y-1.5">
				<div className="min-w-0 flex-1">{body}</div>
				{skip}
			</div>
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
	project,
	busy,
	onAnswer,
}: {
	ask: PendingAsk;
	project: string | null;
	busy: boolean;
	onAnswer: (a: AskAnswer) => void;
}) {
	const plan = ask.permission?.variant === "plan";
	const approve = onceOffered(ask)
		? () => onAnswer({ kind: "permission", decision: "approve", scope: "once" })
		: undefined;
	const withWords = useDeclineWithWords();
	const words = busy ? null : withWords;
	const decline = () =>
		words
			? words(ask.askId)
			: onAnswer({ kind: "permission", decision: "deny" });
	useAskKeys(!busy, { approve: () => approve?.(), decline });
	const covers = alwaysCovers(ask, !!project);
	const variant = useDockVariant("ask");
	return (
		<div className="flex">
			<AskAnswers
				busy={busy}
				keys={KEYS}
				decline={{
					label: plan ? "Keep planning" : declineLabel(!!words),
					run: decline,
					testId: "ask-dock-deny",
					leads: !!words,
				}}
				always={
					covers
						? {
								covers,
								run: () =>
									onAnswer({
										kind: "permission",
										decision: "approve",
										scope: "always",
									}),
								testId: "ask-dock-always",
							}
						: undefined
				}
				approve={approve && { variant, run: approve, testId: "ask-dock-allow" }}
			/>
		</div>
	);
}

function Questions({
	ask,
	corner,
	busy,
	sendRef,
	onAnswer,
}: {
	ask: PendingAsk;
	/** The card's own controls, where the questions carry its heading. */
	corner?: ReactNode;
	busy: boolean;
	/** What Enter in the message box presses. */
	sendRef: RefObject<(() => void) | null>;
	onAnswer: (a: AskAnswer) => void;
}) {
	const { askId, title } = ask;
	const questions = ask.questions ?? [];
	const lead = useDockVariant("ask");
	const host = useHost();
	const form = useAskForm(askId);
	useAskPicks(askId);
	const lone = questions.length === 1;
	const step = Math.min(form.step, questions.length - 1);
	const now = questions[step];
	const last = step === questions.length - 1;
	const track = useRef<HTMLDivElement>(null);
	// A press or key that lands as a question takes another's place was meant for the one before.
	const moved = useRef(Number.NEGATIVE_INFINITY);
	const settled = () => performance.now() - moved.current > SWAP_MS;
	const drawn = useRef<number | null>(null);
	useLayoutEffect(() => {
		const first = drawn.current === null;
		if (drawn.current === step) return;
		drawn.current = step;
		const t = track.current;
		if (!first) moved.current = performance.now();
		if (!t) return;
		if (!first && t.contains(document.activeElement))
			(t.children[step] as HTMLElement | undefined)?.focus({
				preventScroll: true,
			});
		t.scrollTo?.({
			left: step * t.clientWidth,
			behavior: first ? "instant" : "auto",
		});
	}, [step]);
	// A swipe goes to the question it stops on.
	const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(rest.current), []);
	const onScroll = () => {
		clearTimeout(rest.current);
		rest.current = setTimeout(() => {
			const t = track.current;
			if (!t?.clientWidth) return;
			const on = Math.round(t.scrollLeft / t.clientWidth);
			if (on === askForm(host, askId).step) return;
			drawn.current = on;
			moved.current = performance.now();
			goTo(host, askId, on);
		}, 100);
	};
	const single = singlePick(questions);
	const send = (answer: AskAnswer | null) => {
		if (answer) onAnswer(answer);
	};
	const pick = (q: AskQuestion, id: string) => {
		if (lone) {
			if (single) {
				setAskPicks(host, askId, [id]);
				dropWords(host, askId, q.id);
				return send(goOn(host, ask));
			}
			const ticked = askPicks(host, askId);
			return setAskPicks(
				host,
				askId,
				ticked.includes(id) ? ticked.filter((o) => o !== id) : [...ticked, id],
			);
		}
		if (q.multiSelect) {
			const { options } = givenTo(host, ask, q);
			return give(host, askId, q.id, {
				options: options.includes(id)
					? options.filter((o) => o !== id)
					: [...options, id],
			});
		}
		dropWords(host, askId, q.id);
		give(host, askId, q.id, { options: [id] });
		if (!last) goOn(host, ask);
	};
	const said = !!now && isGiven(givenTo(host, ask, now, form));
	const typed = !!now && !!givenTo(host, ask, now, form).other.trim();
	const next = () => {
		if (!busy && settled()) send(goOn(host, ask));
	};
	useLayoutEffect(() => {
		sendRef.current = next;
	});
	// Keys 1 to 9 pick from the question on screen while focus is not in a text field.
	useEffect(() => {
		if (!now) return;
		const onKey = (e: KeyboardEvent) => {
			if (takesKeys(e.target)) return;
			// Enter on another thread's row opens that thread.
			const elsewhere = (e.target as Element).closest?.(
				"a:not([aria-current]),button,[role=dialog]",
			);
			if (e.key === "Enter" && said && !single && !busy && !elsewhere) {
				e.preventDefault();
				if (!e.repeat) next();
				return;
			}
			const n = Number(e.key);
			const opt =
				Number.isInteger(n) && n >= 1 ? now.options[n - 1] : undefined;
			if (!opt || busy) return;
			e.preventDefault();
			if (!e.repeat && settled()) pick(now, opt.id);
		};
		return listenKeys(onKey, { target: document });
	});
	return (
		<div
			className="relative flex flex-col gap-1.5"
			onClickCapture={(e) => {
				if (settled()) return;
				e.preventDefault();
				e.stopPropagation();
			}}
		>
			{corner && (
				<div className="absolute top-0 right-0 z-10 bg-surface-2">{corner}</div>
			)}
			{/* Side by side, so all are as tall as the tallest and going between them moves nothing. */}
			<div
				ref={track}
				onScroll={lone ? undefined : onScroll}
				className={cn(
					"flex",
					!lone &&
						"snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] motion-safe:scroll-smooth",
				)}
				data-testid="ask-dock-track"
			>
				{questions.map((q, at) => (
					<fieldset
						key={q.id}
						className="flex w-full min-w-0 shrink-0 snap-start snap-always flex-col gap-0.5 outline-none"
						inert={at !== step}
						tabIndex={-1}
						aria-label={q.prompt}
						data-testid={
							at === step ? "ask-dock-question" : "ask-dock-question-kept"
						}
					>
						{corner ? (
							<AskHeading
								ask={ask}
								text={q.prompt}
								wide={84}
								className={cn("mb-1 min-h-7 flex-none", CORNER_ROOM)}
								testId={at === step ? "ask-dock-title" : "ask-dock-title-kept"}
							/>
						) : (
							!lone &&
							q.prompt !== title && (
								<legend className="text-meta text-text-2">
									<AskFold text={q.prompt} wide={84}>
										{q.prompt}
									</AskFold>
								</legend>
							)
						)}
						{q.options.map((o, n) => {
							const on = givenTo(host, ask, q, form).options.includes(o.id);
							return (
								<button
									key={o.id}
									type="button"
									disabled={busy}
									aria-pressed={on}
									onClick={() => pick(q, o.id)}
									aria-keyshortcuts={n < 9 ? String(n + 1) : undefined}
									className={cn(
										"flex min-h-7 items-center gap-2 rounded-control px-1.5 py-0.5 text-left text-body text-text-1 hover:bg-surface-4 active:bg-surface-4",
										on && "bg-surface-4",
									)}
									data-testid="ask-dock-option"
								>
									{/* The mark stays on the label's line however far the description wraps. */}
									<span className="flex min-w-0 flex-1 items-start gap-2">
										<span className="flex h-[1lh] shrink-0 items-center">
											<OptionMark on={on} many={q.multiSelect ?? false} />
										</span>
										<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
											{o.label}{" "}
											{o.description && (
												<span className="ml-1 text-meta text-text-3">
													{o.description}
												</span>
											)}
										</span>
									</span>
									{!o.description && n < 9 && (
										<Kbd className="max-md:hidden">{String(n + 1)}</Kbd>
									)}
								</button>
							);
						})}
					</fieldset>
				))}
			</div>
			<div className="flex items-center justify-end gap-1.5">
				{!lone && (
					<span
						className="text-meta text-text-3 tabular-nums"
						aria-live="polite"
						data-testid="ask-dock-step"
					>
						{step + 1} of {questions.length}
					</span>
				)}
				<Button
					variant="text"
					size="sm"
					disabled={busy}
					onClick={() => onAnswer({ kind: "decline" })}
					data-testid="ask-dock-decline"
				>
					{lone ? "Skip" : "Skip all"}
				</Button>
				{!lone && (
					<Button
						variant="secondary"
						size="sm"
						className={cn("ml-auto", step === 0 && "invisible")}
						disabled={busy}
						onClick={() => goTo(host, askId, step - 1)}
						data-testid="ask-dock-back"
					>
						Back
					</Button>
				)}
				{(!single || now?.allowOther) && (
					<Button
						variant={typed ? "primary" : last ? lead : "secondary"}
						size="sm"
						className={cn(!lone && "min-w-12")}
						disabled={busy || (lone && !said)}
						onClick={next}
						data-testid={last ? "ask-dock-submit" : "ask-dock-next"}
					>
						{last ? "Send" : "Next"}
					</Button>
				)}
			</div>
		</div>
	);
}

function InputForm({
	askId,
	fields,
	required,
	busy,
	onAnswer,
}: {
	askId: string;
	fields: Record<string, ElicitField>;
	required: string[];
	busy: boolean;
	onAnswer: (a: AskAnswer) => void;
}) {
	const variant = useDockVariant("ask");
	const host = useHost();
	const [values, setValues] = useState<
		Record<string, string | number | boolean>
	>(
		() =>
			readKept(host, askId)?.values ??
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
	const set = (k: string, v: string | number | boolean) => {
		const next = { ...values, [k]: v };
		setValues(next);
		keep(host, askId, { values: next });
	};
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
			<Button
				type="submit"
				variant={variant}
				className="self-start"
				disabled={busy}
			>
				Answer
			</Button>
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
