// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronDown } from "lucide-react";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { surfaceEntries } from "@/components/kit/registry";
import { Surface } from "@/components/kit/Surface";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import type { MessageEditing } from "@/components/thread/use-message-edit";
import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import {
	useRestoreQueuedMessage,
	useSendQueuedNow,
	useWithdrawQueuedMessage,
} from "@/lib/api/hooks/use-thread-runs-orpc";
import { confirmed, failed } from "@/lib/feedback";
import { formatClock, formatDayClock } from "@/lib/format-time";
import { getErrorMessage } from "@/lib/get-error-message";
import { moreWords, nowKey, waitedFor } from "@/lib/line-words";
import { heldBecause, type LinePause } from "@/lib/paused-line";
import {
	firstToGo,
	type UnsureRow,
	type WaitingMessage,
} from "@/lib/thread-events";
import { capital } from "@/lib/transcript-work";
import { cn } from "@/lib/utils";
import { queuedCtx } from "./message-ctx";
import { OperatorBody, OWN_BUBBLE, OwnClamp } from "./transcript/MessageBody";
import { MessageMeta, useMessageMeta } from "./transcript/MessageMeta";
import { SenderFrame } from "./transcript/SenderFrame";
import { SteerLine, UNDER_MESSAGE } from "./transcript/SteerLine";
import { UnsureList } from "./UnsureList";
import { useShortView, useShownMessages } from "./use-shown-messages";

/** Messages shown before the rest fold, and on a phone while its keyboard is open. */
const ROOM = { page: 3, short: 1 };

/** After a message leaves, a press this soon was meant for that one, not for the one in its place. */
const SWAP_GUARD_MS = 500;

const ICON_BTN =
	"flex size-7 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-3 max-md:size-9";

/** A sender's frame, spaced as the conversation spaces it, so it keeps its height once taken. */
const FRAMED = "gap-0.5 py-0.5";

/** What holds the waiting messages, and Continue. */
export interface HeldLine {
	paused: LinePause;
	/** Schedules, wakes and pull request updates the same Stop held. */
	jobs?: number;
	/** Absent when this device may only watch. */
	onContinue?: () => void;
	pending?: boolean;
	error?: string | null;
	/** The first message's place went while it had focus, and none is left to take it. */
	onFocusLost?: () => void;
}

/** Runs `lost` when `ref` goes while the focus is in it. */
function useFocusLost(
	ref: RefObject<HTMLElement | null>,
	lost: (() => void) | undefined,
) {
	const latest = useRef(lost);
	latest.current = lost;
	// A layout effect's cleanup runs while the element is still in the page, so its focus can be read.
	useLayoutEffect(() => {
		const el = ref.current;
		return () => {
			if (el?.contains(document.activeElement)) latest.current?.();
		};
	}, [ref]);
}

function Continue({ held, count }: { held: HeldLine; count: number }) {
	const { onContinue, jobs = 0, pending = false } = held;
	const button = useRef<HTMLButtonElement>(null);
	useFocusLost(button, held.onFocusLost);
	return (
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
				className="shrink-0"
				// Never `disabled`: that would drop the focus of whoever just pressed it.
				aria-disabled={pending || undefined}
				onClick={() => !pending && onContinue?.()}
				data-testid="line-continue"
			>
				<span className={cn(pending && "text-text-3")}>
					{count ? `Continue (${count})` : "Continue"}
				</span>
			</Button>
		</Hint>
	);
}

/**
 * The messages the agent has not taken, where the conversation ends (#1334): quiet while they
 * wait, in the order they go, and each solid in the same place once the agent has it.
 */
export function WaitingList({
	queued,
	crossing,
	given = [],
	unsure = [],
	resends,
	held = null,
	runId,
	viewOnly = false,
	editing,
	editor,
	onSave,
	onRemoved,
	nowLabel = "Send now",
	nowLabels,
}: {
	queued: readonly WaitingMessage[];
	/** Of `queued`, the ones on their way to the agent: nothing can be done to them. */
	crossing?: ReadonlySet<string>;
	/** What the agent has and hasn't said it read. */
	given?: readonly UnsureRow[];
	/** What the agent may not have read. */
	unsure?: readonly UnsureRow[];
	/** The message the failure's own button sends again. */
	resends?: UnsureRow;
	/** Set while nothing in `queued` goes by itself. */
	held?: HeldLine | null;
	runId?: string;
	/** This device may watch, not send: the messages carry no buttons. */
	viewOnly?: boolean;
	/** Absent where nothing can be edited. */
	editing?: MessageEditing;
	/** The field of the open edit, drawn in its message's bubble. */
	editor?: ReactNode;
	/** Saves the open edit. */
	onSave?: () => void;
	onRemoved?: (messageId: string) => void;
	/** The name for each thing it can do to a turn that takes messages. */
	nowLabels?: Partial<Record<"joins" | "waits" | "stops", string>>;
	/** Names what Send now does to the work. */
	nowLabel?: string;
}) {
	const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
	const [error, setError] = useState<string | null>(null);
	const [all, setAll] = useState(false);
	const list = useRef<HTMLUListElement>(null);
	const now = useNow(30_000);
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
	const room = useShortView() ? ROOM.short : ROOM.page;
	const on = useShownMessages(
		live.map((m) => m.key),
		room,
		live.flatMap((m) => (editing?.placeOf(m) === "here" ? [m.key] : [])),
	);
	const rows = all ? live : live.filter((m) => on.has(m.key));
	const hidden = live.filter((m) => !rows.includes(m));
	const leftAt = useRef(0);
	const drawn = useRef<readonly string[]>([]);
	const keys = rows.map((m) => m.key);
	useEffect(() => {
		if (drawn.current.some((k) => !keys.includes(k)))
			leftAt.current = Date.now();
		drawn.current = keys;
	});
	const meant = () => Date.now() - leftAt.current > SWAP_GUARD_MS;
	const onFocusLost = held?.onFocusLost;
	const focusNext = () =>
		requestAnimationFrame(() => {
			if (document.activeElement !== document.body) return;
			const next = list.current?.querySelector<HTMLElement>("[data-waits]");
			if (next) next.focus({ preventScroll: true });
			else onFocusLost?.();
		});
	const first = viewOnly ? undefined : firstToGo(live)?.key;
	const fail = (e: unknown) => setError(getErrorMessage(e));
	const wrong = held?.error ?? error;
	const canFold = all && live.length > room;
	return (
		<li className="flex min-w-0 flex-col" data-testid="waiting-list">
			{runId && (unsure.length > 0 || resends) && (
				<UnsureList
					rows={unsure}
					resends={resends}
					runId={runId}
					viewOnly={viewOnly}
				/>
			)}
			<ul
				ref={list}
				className="m-0 flex list-none flex-col gap-1 p-0"
				data-testid="waiting-rows"
			>
				{given.map((m) => (
					<GivenRow key={m.messageId} m={m} now={now} runId={runId} />
				))}
				{rows.map((m, i) => (
					<WaitingRow
						key={m.key}
						m={m}
						n={live.indexOf(m) + 1}
						of={live.length}
						next={live.indexOf(m) === 0}
						{...(held && i === 0
							? {
									held,
									count: live.filter((x) => !x.editId && !x.passesHold).length,
								}
							: {})}
						first={m.key === first}
						now={now}
						runId={runId}
						viewOnly={viewOnly || !runId || !!crossing?.has(m.messageId ?? "")}
						place={editing?.placeOf(m) ?? (m.editId ? "elsewhere" : null)}
						canEdit={!!editing}
						editor={editor}
						onSave={onSave}
						onFocusLost={focusNext}
						ctx={{
							pending:
								remove.isPending || sendNow.isPending || !!editing?.pending,
							nowLabel: m.now ? (nowLabels?.[m.now] ?? nowLabel) : nowLabel,
							edit: () => editing?.start(m),
							cancelEdit: () => editing?.cancel(m),
							remove: () => {
								const { messageId } = m;
								if (!runId || !messageId || !meant()) return;
								setError(null);
								remove.mutate(
									{ id: runId, messageId },
									{
										onSuccess: () => {
											setRemoved((r) => new Set(r).add(messageId));
											editing?.removed(messageId);
											onRemoved?.(messageId);
										},
										onError: fail,
									},
								);
							},
							sendNow: () => {
								if (!runId || !m.messageId || !meant()) return;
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
					className="flex min-h-7 max-w-full min-w-0 items-center gap-2 self-end rounded-control px-1 text-meta text-text-3 outline-none hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
					data-testid="waiting-more"
				>
					<ChevronDown
						aria-hidden
						className={cn("size-3.5 shrink-0", all && "rotate-180")}
					/>
					<Text overflow="truncate">
						{hidden.length ? moreWords(hidden) : "Show fewer"}
					</Text>
				</button>
			)}
			{wrong && (
				<p className="self-end text-meta text-danger" role="alert">
					{wrong}
				</p>
			)}
		</li>
	);
}

const EDIT_WORDS = {
	here: null,
	left: "You are still editing this",
	elsewhere: "Editing on another device",
} as const;

/** Its words, files and quotes, drawn as they are once sent. */
function Body({
	m,
	runId,
}: {
	m: Pick<WaitingMessage, "text" | "attachments" | "quotes" | "references">;
	runId?: string;
}) {
	return (
		<OperatorBody
			text={m.text}
			files={m.attachments}
			quotes={m.quotes}
			references={m.references}
			here={runId}
			base={runId ? `/api/threads/${runId}/attachments` : null}
		/>
	);
}

const sentBy = (m: Pick<WaitingMessage, "kind" | "from" | "app" | "link">) =>
	m.from
		? {
				source: m.kind ?? "thread",
				name: m.from,
				app: m.app,
				link: m.link,
			}
		: null;

/** A message the agent was given while it works: solid, and it says so until the agent has read it. */
function GivenRow({
	m,
	now,
	runId,
}: {
	m: UnsureRow;
	now: number | null;
	runId?: string;
}) {
	const other = sentBy(m);
	const age = waitedFor(m.handedAt, now);
	const body = <Body m={m} runId={runId} />;
	return (
		<li
			className={cn("flex min-w-0 flex-col", other && FRAMED)}
			data-testid="handed-row"
		>
			{other ? (
				<SenderFrame {...other} at={m.handedAt} text={m.text}>
					{body}
				</SenderFrame>
			) : (
				<div className={cn(OWN_BUBBLE, "bg-surface-3")}>
					<OwnClamp foldKey={m.messageId} text={m.text}>
						{body}
					</OwnClamp>
				</div>
			)}
			<SteerLine
				word={m.sending ? "Sending" : "Steering"}
				why={m.why}
				framed={!!other}
			>
				{age && <span className="tabular-nums">{` · ${age}`}</span>}
			</SteerLine>
		</li>
	);
}

function WaitingRow({
	m,
	n,
	of,
	next,
	held,
	count = 0,
	first,
	now,
	runId,
	viewOnly,
	place,
	canEdit,
	editor,
	onSave,
	onFocusLost,
	ctx: does,
}: {
	m: WaitingMessage;
	n: number;
	of: number;
	/** It is at the head of the line. */
	next: boolean;
	/** It says what holds the line, and offers Continue for `count` messages. */
	held?: HeldLine;
	count?: number;
	/** Ctrl+Enter in the empty box sends it. */
	first: boolean;
	now: number | null;
	runId?: string;
	viewOnly: boolean;
	place: keyof typeof EDIT_WORDS | null;
	canEdit: boolean;
	editor?: ReactNode;
	onSave?: () => void;
	onFocusLost: () => void;
	ctx: { pending: boolean } & Parameters<typeof queuedCtx>[1];
}) {
	const { pending, ...run } = does;
	const self = useRef<HTMLLIElement>(null);
	useFocusLost(self, onFocusLost);
	const meta = useMessageMeta();
	const here = place === "here" && !!editor;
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
	const other = sentBy(m);
	const written =
		m.at && now !== null
			? `Written ${formatDayClock(m.at, now)}${m.editedAt ? `, edited ${formatDayClock(m.editedAt, now)}` : ""}`
			: null;
	const why = `${n} of ${of}: ${m.why ?? "waits for the agent's next pause"}`;
	const says = place
		? EDIT_WORDS[place]
		: m.nowBy && m.nowBy !== "you"
			? `Sent now by ${m.nowBy}`
			: next
				? "Goes next"
				: null;
	const body = <Body m={m} runId={runId} />;
	const row = (
		<li
			ref={self}
			tabIndex={-1}
			data-waits=""
			className={cn("flex min-w-0 flex-col outline-none", other && FRAMED)}
			data-testid="waiting-row"
			data-state={place ?? "waiting"}
		>
			{here ? (
				<div
					className={cn(
						OWN_BUBBLE,
						"w-full outline-1 -outline-offset-1 outline-accent outline-solid",
					)}
					data-testid="waiting-editing"
				>
					{editor}
				</div>
			) : other ? (
				<SenderFrame {...other} quiet at={m.at} text={m.text}>
					{body}
				</SenderFrame>
			) : (
				<div
					className={cn(
						OWN_BUBBLE,
						"text-text-2 outline-1 -outline-offset-1 outline-surface-4 outline-solid",
					)}
					data-testid="waiting-text"
					{...meta.host}
				>
					{written && (
						<MessageMeta
							open={meta.open}
							dismissed={meta.dismissed}
							side="left"
						>
							{written}
						</MessageMeta>
					)}
					<OwnClamp foldKey={m.messageId ?? m.key} text={m.text}>
						{body}
					</OwnClamp>
				</div>
			)}
			<div
				className={cn(
					UNDER_MESSAGE,
					other && !here ? "pl-[18px]" : "justify-end",
					// On a phone what holds the line takes its own row, so it reads in full.
					held && !here && "max-md:flex-wrap",
				)}
			>
				{here ? (
					<>
						<span className="truncate px-1 max-md:hidden">
							Enter saves, Esc cancels
						</span>
						<Button
							variant="ghost"
							size="sm"
							onClick={ctx.queued?.cancelEdit}
							data-testid="edit-cancel"
						>
							Cancel
						</Button>
						<Hint
							label="Save"
							meta={`${nowKey()}+Enter saves and sends now`}
							keys={["Enter"]}
							side="top"
						>
							<Button
								variant="secondary"
								size="sm"
								onClick={onSave}
								data-testid="edit-save"
							>
								Save
							</Button>
						</Hint>
					</>
				) : (
					<>
						{held ? (
							<Hint
								label={capital(heldBecause(held.paused))}
								meta={`Since ${formatClock(held.paused.since)}`}
							>
								<span
									role="status"
									dir="auto"
									className={cn(
										"flex min-w-0 px-1 text-text-1 max-md:basis-full max-md:pt-1.5",
										!other && "max-md:justify-end",
									)}
									data-testid="line-held"
								>
									<Text
										overflow="truncate"
										told
										className="max-md:break-words max-md:whitespace-normal"
									>
										{capital(heldBecause(held.paused))}
									</Text>
								</span>
							</Hint>
						) : (
							says && (
								<Hint label={says} meta={why}>
									<span
										className={cn("flex min-w-0 px-1", place && "text-accent")}
										data-testid={place ? "waiting-edit-state" : "waiting-why"}
									>
										<Text overflow="truncate" told>
											{says}
										</Text>
									</span>
								</Hint>
							)
						)}
						{held?.onContinue && <Continue held={held} count={count} />}
						{!viewOnly &&
							surfaceEntries("message.queued", "more", ctx).map((e) => {
								if ("separator" in e) return null;
								const press = {
									"aria-label": e.label,
									// Still hoverable and focusable when off, so it can say why.
									"aria-disabled": !!e.disabled || undefined,
									"data-testid": e.id.replace(".", "-"),
									onClick: e.onSelect,
								};
								if (place && e.id === "queued.edit")
									return (
										<Button key={e.id} size="sm" variant="secondary" {...press}>
											{e.label}
										</Button>
									);
								return (
									<Hint
										key={e.id}
										label={e.why ? `${e.label}: ${e.why}` : e.label}
										{...(first && e.id === "queued.sendNow"
											? {
													meta: "With an empty box",
													keys: [nowKey(), "Enter"],
												}
											: {})}
										side="top"
									>
										<button type="button" {...press} className={ICON_BTN}>
											{e.icon && <e.icon className="size-3.5" aria-hidden />}
										</button>
									</Hint>
								);
							})}
					</>
				)}
			</div>
		</li>
	);
	// Without a button to offer, its right-click menu would open empty.
	return viewOnly || here ? (
		row
	) : (
		<Surface id="message.queued" ctx={ctx}>
			{row}
		</Surface>
	);
}
