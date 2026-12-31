// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskAnswer, AskQuestion, PendingAsk } from "@prismalens/wire";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
} from "react";
import { OptionMark } from "@/components/kit/OptionMark";
import { AskHeading } from "@/components/shared/AskCommand";
import { AskFold } from "@/components/shared/AskFold";
import { Press } from "@/components/shared/Press";
import { Kbd } from "@/components/shell/RowAsk";
import { Button } from "@/components/ui/button";
import { listenKeys } from "@/hooks/use-global-shortcuts";
import {
	askForm,
	dropWords,
	give,
	givenTo,
	goOn,
	goTo,
	isGiven,
	singlePick,
	useAskForm,
} from "@/lib/ask-form";
import { askPicks, setAskPicks, useAskPicks } from "@/lib/ask-picks";
import { takesKeys } from "@/lib/takes-keys";
import { cn } from "@/lib/utils";
import { useDockVariant } from "./dock-lead";

/** A press or key this soon after a question took another's place was meant for that one. */
const SWAP_MS = 400;

/** Beside the card's own controls: one, or a pager with it. */
const CORNER_ROOM = "pr-10 max-md:pr-14";

/** Several questions one at a time, side by side; the message box takes each own answer. */
export function SidewaysQuestions({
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
			if (on === askForm(askId).step) return;
			drawn.current = on;
			moved.current = performance.now();
			goTo(askId, on);
		}, 100);
	};
	const single = singlePick(questions);
	const send = (answer: AskAnswer | null) => {
		if (answer) onAnswer(answer);
	};
	const pick = (q: AskQuestion, id: string) => {
		if (lone) {
			if (single) {
				setAskPicks(askId, [id]);
				dropWords(askId, q.id);
				return send(goOn(ask));
			}
			const ticked = askPicks(askId);
			return setAskPicks(
				askId,
				ticked.includes(id) ? ticked.filter((o) => o !== id) : [...ticked, id],
			);
		}
		if (q.multiSelect) {
			const { options } = givenTo(ask, q);
			return give(askId, q.id, {
				options: options.includes(id)
					? options.filter((o) => o !== id)
					: [...options, id],
			});
		}
		dropWords(askId, q.id);
		give(askId, q.id, { options: [id] });
		if (!last) goOn(ask);
	};
	const said = !!now && isGiven(givenTo(ask, now, form));
	const typed = !!now && !!givenTo(ask, now, form).other.trim();
	const next = () => {
		if (!busy && settled()) send(goOn(ask));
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
							const on = givenTo(ask, q, form).options.includes(o.id);
							return (
								<Press
									key={o.id}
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
								</Press>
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
						onClick={() => goTo(askId, step - 1)}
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
