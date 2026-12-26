// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Check,
	ChevronDown,
	Ellipsis,
	FileText,
	Hand,
	Pencil,
	X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Mark } from "@/components/kit/Mark";
import { surfaceEntries } from "@/components/kit/registry";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import { Kbd } from "@/components/shell/RowAsk";
import { useBoxEmpty } from "@/components/thread/composer/dock-lead";
import type { MessageEditing } from "@/components/thread/use-message-edit";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import {
	useRestoreQueuedMessage,
	useSendQueuedNow,
	useWithdrawQueuedMessage,
} from "@/lib/api/hooks/use-investigations-orpc";
import { confirmed, failed } from "@/lib/feedback";
import { formatClock, formatDayClock } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import {
	firstToGo,
	type UnsureRow,
	type WaitingMessage,
} from "@/lib/investigation-events";
import { moreWords, nowKey, SENDER, waitedFor } from "@/lib/line-words";
import { heldBecause, type LinePause } from "@/lib/paused-line";
import { cn } from "@/lib/utils";
import { queuedCtx } from "./message.actions";
import { UnsureList } from "./UnsureList";
import { useStillRows } from "./use-still-rows";

/** Rows shown before the rest folds. */
const ROWS = 3;

const ICON_BTN =
	"flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-3";

/** What holds the waiting messages, and Continue. */
export interface HeldLine {
	paused: LinePause;
	/** Schedules, wakes and pull request updates the same Stop held. */
	jobs?: number;
	/** Absent when this device may only watch. */
	onContinue?: () => void;
	pending?: boolean;
	error?: string | null;
	/** The heading went while Continue had focus. */
	onFocusLost?: () => void;
}

function HeldHeading({ held, count }: { held: HeldLine; count: number }) {
	const { paused, onContinue, jobs = 0, pending = false } = held;
	const button = useRef<HTMLButtonElement>(null);
	const lost = useRef(held.onFocusLost);
	lost.current = held.onFocusLost;
	const offered = !!onContinue;
	// Cleanup of a layout effect runs while the button is still in the page, so its focus can be read.
	useLayoutEffect(() => {
		if (!offered) return;
		const el = button.current;
		return () => {
			if (el && document.activeElement === el) lost.current?.();
		};
	}, [offered]);
	return (
		<div
			className="flex min-h-8 min-w-0 items-center gap-2 text-meta"
			data-testid="line-held"
		>
			<Hand
				aria-hidden
				className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
			/>
			<Hint label={`Since ${formatClock(paused.since)}`}>
				<span
					role="status"
					dir="auto"
					className="line-clamp-2 min-w-0 text-text-1"
					data-testid="line-held-why"
				>
					{`Waiting, because ${heldBecause(paused)}`}
				</span>
			</Hint>
			{onContinue && (
				<Hint
					label="Sends them on, one turn each"
					meta={
						jobs
							? `${jobs} ${jobs === 1 ? "schedule or update goes" : "schedules and updates go"} on too`
							: undefined
					}
					side="top"
				>
					<Button
						ref={button}
						variant="secondary"
						size="sm"
						className="ml-auto shrink-0 touch:h-11"
						// Never `disabled`: that would drop the focus of whoever just pressed it.
						aria-disabled={pending || undefined}
						onClick={() => !pending && onContinue()}
						data-testid="line-continue"
					>
						<span className={cn(pending && "text-text-3")}>
							{count ? `Continue (${count})` : "Continue"}
						</span>
					</Button>
				</Hint>
			)}
		</div>
	);
}

/**
 * The messages that wait for the agent, above the message box, in the order they go (#1334): who
 * sent each, how long it has waited, and Send now, Edit and Remove.
 */
export function WaitingList({
	queued,
	onItsWay = [],
	held = null,
	runId,
	viewOnly = false,
	editing,
	nowLabel = "Send now",
	nowLabels,
	handed,
}: {
	queued: readonly WaitingMessage[];
	/** What the agent has and hasn't said it read. */
	onItsWay?: readonly UnsureRow[];
	/** Set while nothing in `queued` goes by itself. */
	held?: HeldLine | null;
	runId?: string;
	/** This device may watch, not send: the rows carry no buttons. */
	viewOnly?: boolean;
	/** Absent where no message box is there to edit in. */
	editing?: MessageEditing;
	/** The name for each thing it can do to a turn that takes messages. */
	nowLabels?: Partial<Record<"joins" | "waits" | "stops", string>>;
	/** Names what Send now does to the work. */
	nowLabel?: string;
	/** The messages the agent got, so a row that left can say so. */
	handed?: ReadonlySet<string>;
}) {
	const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string | null>(null);
	const [all, setAll] = useState(false);
	const [open, setOpen] = useState<string | null>(null);
	const now = useNow(30_000);
	const empty = useBoxEmpty();
	const restore = useRestoreQueuedMessage();
	const sendNow = useSendQueuedNow();
	const back = (messageId: string) =>
		setRemoved((r) => new Set([...r].filter((k) => k !== messageId)));
	const putBack = (id: string, messageId: string) =>
		restore.mutateAsync({ id, messageId }).then(
			() => back(messageId),
			(e: unknown) =>
				failed({
					key: `remove:${messageId}`,
					what: "Not undone",
					why: getErrorMessage(e),
				}),
		);
	// On the hook, not the click: removing the last message takes this list off the page.
	const remove = useWithdrawQueuedMessage(({ undoMs }, { id, messageId }) => {
		if (!undoMs) return;
		confirmed({
			key: `remove:${messageId}`,
			what: "Message removed",
			duration: undoMs,
			action: {
				label: "Undo",
				onClick: () => void putBack(id, messageId),
				testId: "queued-undo",
			},
		});
	});
	const live = queued.filter((m) => !removed.has(m.messageId ?? m.key));
	const { rows, hidden, hold } = useStillRows(
		live,
		all ? Number.POSITIVE_INFINITY : ROWS,
		(m) => editing?.placeOf(m) === "here",
	);
	// A row kept still under the pointer already says so: the same message never shows twice.
	const kept = new Set(
		rows.flatMap((r) => (r.gone ? [r.message.messageId] : [])),
	);
	const given = onItsWay.filter((m) => !kept.has(m.messageId));
	const onWay = runId && given.length > 0 && (
		<UnsureList rows={given} runId={runId} viewOnly handed />
	);
	if (!rows.length && !hidden.length) return onWay || null;
	const first = empty && !viewOnly ? firstToGo(live)?.key : undefined;
	const fail = (e: unknown) => setError(getErrorMessage(e));
	const wrong = held?.error ?? error;
	const canFold = all && live.length > ROWS;
	return (
		<>
			{onWay}
			<div
				className="flex min-w-0 flex-col"
				data-testid="waiting-list"
				{...hold}
			>
				{held && (
					<HeldHeading
						held={held}
						count={live.filter((m) => !m.editId && !m.passesHold).length}
					/>
				)}
				<ul
					className={cn(
						"flex flex-col",
						all &&
							"max-h-[40vh] overflow-x-hidden overflow-y-auto overscroll-contain",
					)}
					data-testid="waiting-rows"
				>
					{rows.map(({ message: m, gone }) => (
						<WaitingRow
							key={m.key}
							m={m}
							n={live.findIndex((x) => x.key === m.key) + 1}
							of={live.length}
							gone={
								!gone
									? null
									: removed.has(m.messageId ?? m.key)
										? "Removed"
										: m.messageId &&
												(handed?.has(m.messageId) ||
													onItsWay.some((o) => o.messageId === m.messageId))
											? "Handed over"
											: "No longer waiting"
							}
							first={m.key === first}
							now={now}
							open={open === m.key}
							onOpen={() => setOpen((k) => (k === m.key ? null : m.key))}
							viewOnly={viewOnly || !runId}
							place={editing?.placeOf(m) ?? (m.editId ? "elsewhere" : null)}
							canEdit={!!editing}
							ctx={{
								pending:
									remove.isPending || sendNow.isPending || !!editing?.pending,
								nowLabel: m.now ? (nowLabels?.[m.now] ?? nowLabel) : nowLabel,
								edit: () => editing?.start(m),
								cancelEdit: () => editing?.cancel(m),
								remove: () => {
									const { messageId } = m;
									if (!runId || !messageId) return;
									setError(null);
									remove.mutate(
										{ id: runId, messageId },
										{
											onSuccess: () => {
												setRemoved((r) => new Set(r).add(messageId));
												editing?.removed(messageId);
											},
											onError: fail,
										},
									);
								},
								sendNow: () => {
									if (!runId || !m.messageId) return;
									setError(null);
									sendNow.mutate(
										{
											id: runId,
											messageId: m.messageId,
											...(m.now && m.now !== "stops" ? { keepWork: true } : {}),
										},
										{ onError: fail },
									);
								},
							}}
						/>
					))}
				</ul>
				{(hidden.length > 0 || canFold) && (
					<button
						type="button"
						aria-expanded={all}
						onClick={() => setAll((a) => !a)}
						className="flex min-h-7 min-w-0 items-center gap-2 rounded-control text-left text-meta text-text-3 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:min-h-11"
						data-testid="waiting-more"
					>
						<ChevronDown
							aria-hidden
							className={cn("size-3.5 shrink-0", all && "rotate-180")}
						/>
						<span className="min-w-0 truncate">
							{hidden.length ? moreWords(hidden) : "Show fewer"}
						</span>
					</button>
				)}
				{wrong && (
					<p className="text-meta text-danger" role="alert">
						{wrong}
					</p>
				)}
			</div>
		</>
	);
}

const EDIT_WORDS = {
	here: "Editing",
	left: "You are still editing this",
	elsewhere: "Editing on another device",
} as const;

function WaitingRow({
	m,
	n,
	of,
	gone,
	first,
	now,
	open,
	onOpen,
	viewOnly,
	place,
	canEdit,
	ctx: does,
}: {
	m: WaitingMessage;
	n: number;
	of: number;
	/** What became of it, once it left the line under the pointer. */
	gone: string | null;
	/** Ctrl+Enter in the empty box sends it. */
	first: boolean;
	now: number | null;
	open: boolean;
	onOpen: () => void;
	viewOnly: boolean;
	place: keyof typeof EDIT_WORDS | null;
	canEdit: boolean;
	ctx: { pending: boolean } & Omit<Parameters<typeof queuedCtx>[1], never>;
}) {
	const { pending, ...run } = does;
	const ctx = queuedCtx(
		{
			claimable: !!m.messageId,
			pending,
			noEdit: !!m.noEdit || !canEdit,
			notYours: !!m.notYours,
			waitsTurn: !!m.canSendNow,
			viewOnly,
			editingHere: place === "here",
			editLeft: place === "left",
			editElsewhere: place === "elsewhere",
		},
		run,
	);
	const offers = !viewOnly && !gone;
	const age = m.at ? waitedFor(m.at, now) : null;
	const written =
		m.at && now !== null
			? `Written ${formatDayClock(m.at, now)}${m.editedAt ? `, edited ${formatDayClock(m.editedAt, now)}` : ""}`
			: null;
	const word = m.why
		? [
				`Waiting, ${n} of ${of}`,
				...(m.nowBy ? [`sent now by ${m.nowBy}`] : []),
				m.why,
			].join(": ")
		: `Queued ${n} of ${of}: waits for the agent's next pause`;
	const inbound = m.kind && m.kind !== "person" && m.kind !== "system";
	const row = (
		<li
			tabIndex={-1}
			data-row={m.key}
			className={cn("min-w-0 text-meta outline-none", gone && "opacity-45")}
			data-testid="waiting-row"
			data-state={gone ? "gone" : (place ?? "waiting")}
		>
			<div className="flex min-h-7 min-w-0 items-center gap-2 touch:min-h-11">
				{gone ? (
					<Check aria-hidden className="size-3.5 shrink-0 text-text-3" />
				) : place ? (
					<Pencil aria-hidden className="size-3.5 shrink-0 text-accent" />
				) : inbound && !m.nowBy ? (
					<Mark
						id="inbound"
						state={m.kind === "child" ? "thread" : (m.kind as string)}
						word={word}
					/>
				) : (
					<Mark
						id="delivery"
						state={m.nowBy ? "steered" : "queued"}
						word={word}
					/>
				)}
				<button
					type="button"
					aria-expanded={open}
					onClick={onOpen}
					className="flex min-w-0 flex-1 items-center gap-1 rounded-[4px] text-left text-text-2 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent"
					data-testid="waiting-text"
				>
					{m.from && (
						<span className={cn("text-text-3", SENDER)}>{m.from}: </span>
					)}
					<span dir="auto" className="min-w-0 truncate">
						{m.text}
					</span>
				</button>
				{m.attachments.length > 0 && (
					<Hint label={m.attachments.map((a) => a.name).join(", ")}>
						<span className="inline-flex shrink-0 items-center gap-1 text-text-3 tabular-nums">
							<FileText className="size-3" aria-hidden />
							<span className="sr-only">Files: </span>
							{m.attachments.length}
						</span>
					</Hint>
				)}
				{gone ? (
					<span className="shrink-0 text-text-3" data-testid="waiting-gone">
						{gone}
					</span>
				) : place ? (
					<span
						className="shrink-0 text-accent"
						data-testid="waiting-edit-state"
					>
						{EDIT_WORDS[place]}
					</span>
				) : (
					age && (
						<Hint label={written ?? age}>
							<span
								className="shrink-0 text-text-3 tabular-nums"
								data-testid="waiting-age"
							>
								{age}
							</span>
						</Hint>
					)
				)}
				{offers && (
					<>
						<span className="flex shrink-0 items-center gap-1 max-md:hidden">
							{surfaceEntries("message.queued", "more", ctx).map((e) => {
								if ("separator" in e) return null;
								const why = e.why ? `${e.label}: ${e.why}` : e.label;
								const press = {
									"aria-label": e.label,
									// Still hoverable and focusable when off, so it can say why.
									"aria-disabled": !!e.disabled || undefined,
									"data-testid": `queued-${e.id}`,
									onClick: e.onSelect,
								};
								if (place && e.id !== "remove")
									return place === "here" ? null : (
										<Button
											key={e.id}
											size="sm"
											variant={e.id === "edit" ? "secondary" : "ghost"}
											{...press}
										>
											{e.label}
										</Button>
									);
								if (first && e.id === "sendNow")
									return (
										<Hint key={e.id} label={why} side="top">
											<button
												type="button"
												{...press}
												className="inline-flex h-6 items-center gap-1 rounded-control px-1 text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent"
											>
												{e.icon && (
													<e.icon
														className="size-3.5 text-text-3"
														aria-hidden
													/>
												)}
												Send now
												<Kbd>{`${nowKey()} ↵`}</Kbd>
											</button>
										</Hint>
									);
								return (
									<Hint key={e.id} label={why} side="top">
										<button type="button" {...press} className={ICON_BTN}>
											{e.icon && <e.icon className="size-3.5" aria-hidden />}
										</button>
									</Hint>
								);
							})}
						</span>
						<SurfaceMore
							id="message.queued"
							ctx={ctx}
							trigger={
								<button
									type="button"
									aria-label="Message actions"
									className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-control text-text-3 outline-none focus-visible:ring-2 focus-visible:ring-accent md:hidden"
									data-testid="waiting-menu"
								>
									<Ellipsis className="size-4" aria-hidden />
								</button>
							}
						/>
					</>
				)}
			</div>
			{open && (
				<div
					className="mb-1 max-h-40 overflow-y-auto overscroll-contain rounded-control bg-surface-2 px-2.5 py-1.5"
					data-testid="waiting-full"
				>
					<p
						dir="auto"
						className="text-body whitespace-pre-wrap text-text-1 [overflow-wrap:anywhere]"
					>
						{m.text}
					</p>
					{(m.from || written) && (
						<p className="pt-1 text-text-3 [overflow-wrap:anywhere]">
							{[m.from && `From ${m.from}`, written].filter(Boolean).join(". ")}
						</p>
					)}
				</div>
			)}
		</li>
	);
	// Without a button to offer, its right-click menu would open empty.
	return offers ? (
		<Surface id="message.queued" ctx={ctx}>
			{row}
		</Surface>
	) : (
		row
	);
}
