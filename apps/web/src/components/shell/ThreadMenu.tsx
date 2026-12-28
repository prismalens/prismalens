// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	eachPart,
	isWorkflowLive,
	type SettlePreview,
	type ThreadRow,
	type ThreadStartSubject,
} from "@prismalens/wire";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { MoreHorizontal } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { setPageSurface } from "@/components/kit/active-surface";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { FormDialog } from "@/components/shared/FormDialog";
import { primeAside } from "@/components/thread/aside-bus";
import { openNewThread } from "@/components/thread/composer/quote";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { setArchivedNow, userMovedThreads } from "@/hooks/use-list-hold";
import { useOperator } from "@/hooks/use-operator";
import { toast } from "@/hooks/use-toast";
import {
	threadMenuMutations,
	useRenameThread,
} from "@/lib/api/hooks/use-threads-orpc";
import { copyPending, copyText } from "@/lib/clipboard";
import { getErrorMessage } from "@/lib/get-error-message";
import { type AnyHost, hostSession, useHost } from "@/lib/host/session";
import { lazyPart } from "@/lib/lazy";
import { openRow } from "@/lib/open-row";
import { PROJECT_SETTINGS_ANCHOR } from "@/lib/project-source";
import { senderName } from "@/lib/sender";
import { settleEndsLine } from "@/lib/settle-holds";
import { threadLink } from "@/lib/thread-rows";
import { heldLine, rowSettleable, rowSettled } from "@/lib/thread-status";
import { pinThread } from "./pin-thread";
import type {
	PageState,
	ThreadCtx,
	ThreadPageControls,
} from "./thread.actions";

// The schedule dialog loads only when the item is picked (#1101 cat 12).
const AddSchedule = lazyPart(
	() =>
		import("@/components/schedules/schedule-templates").then(
			(m) => m.AddScheduleFromThread,
		),
	null,
	{ now: true },
);

const DeleteThreadDialog = lazyPart(
	() => import("./DeleteThreadDialog").then((m) => m.DeleteThreadDialog),
	null,
	{ now: true },
);

export interface ScheduleFrom {
	subject: ThreadStartSubject;
	prUrl?: string;
}

/** The thread fields the menu reads; a feed row and an open thread both carry them. */
export type MenuThread = Pick<
	ThreadRow,
	| "id"
	| "title"
	| "status"
	| "repositoryId"
	| "settledAt"
	| "pinnedAt"
	| "archivedAt"
> &
	Partial<
		Pick<
			ThreadRow,
			"section" | "state" | "waitingAsk" | "awaitingApprovalAt" | "line"
		>
	>;

/** What Settle ends, before it runs (#1101 category 2): "Ends 2 watches, 1 schedule and 3 worktrees". */
export function settlePreviewLine(p: SettlePreview): string {
	return settleEndsLine(p);
}

/** Plain text of a thread's messages: the user's and the agent's words, in order. */
export function transcriptText(events: readonly CanonicalEvent[]): string {
	const lines: string[] = [];
	for (const e of events) {
		if (e.kind === "operator_message")
			for (const m of eachPart(e)) lines.push(`${senderName(m)}: ${m.text}`);
		else if (e.kind === "agent_step" && e.text?.trim())
			lines.push(`Agent: ${e.text.trim()}`);
	}
	return lines.join("\n\n");
}

export async function allEvents(
	host: AnyHost,
	id: string,
): Promise<CanonicalEvent[]> {
	const { client } = hostSession(host);
	const out: CanonicalEvent[] = [];
	let cursor: number | undefined;
	for (let n = 0; n < 50; n++) {
		const page = await client.threadRuns.getEvents({
			id,
			limit: 200,
			...(cursor !== undefined ? { cursor } : {}),
		});
		out.push(...page.events);
		if (page.nextCursor === null) break;
		cursor = page.nextCursor;
	}
	return out;
}

/** A notice's one button. */
const noticeButton = (label: string, testId: string, onClick: () => void) => (
	<Button size="sm" variant="secondary" onClick={onClick} data-testid={testId}>
		{label}
	</Button>
);

/** Why "Rename automatically" kept the title, by the server's outcome. */
const NAME_AGAIN_WHY: Record<string, string> = {
	off: "Thread titles are off in Settings, Models.",
	"no-model":
		"This agent lists no small model. Pick one in Thread titles in Settings, Models.",
	kept: "The title changed while it was being named.",
	empty: "The model gave no usable title.",
	failed: "The agent could not name it this time.",
};

/**
 * A thread's context for the registry (#1125): the row offers Rename, Pin,
 * Archive and Settle on ⋯ and on right-click; the header offers Rename, Settle,
 * Archive; the palette adds Open, Copy transcript and Copy link.
 */
export function useThreadCtx(
	thread: MenuThread,
	{
		onRename,
		onSettle,
		onUnsettled,
		onDone,
		scheduleFrom,
		row = false,
	}: {
		/** A row's menu offers Settle by the row's own rule, never on an ask. */
		row?: boolean;
		/** The row renames in place; without it the menu asks in a dialog. */
		onRename?: () => void;
		onSettle?: () => void;
		/** The page's own echo of Unsettle: null at once, undefined when it failed. */
		onUnsettled?: (at: null | undefined, answered?: boolean) => void;
		/** Runs before an action, e.g. closing the palette. */
		onDone?: () => void;
		/** The open thread's own subject and PR for Add scheduled task. */
		scheduleFrom?: ScheduleFrom;
	} = {},
) {
	const host = useHost();
	const { orpc } = host;
	// Each dialog keeps the thread that opened it: the header's thread can change under it.
	const [renaming, setRenaming] = useState<MenuThread | null>(null);
	const [scheduling, setScheduling] = useState<{
		id: string;
		title: string | null;
		repositoryId: string | null;
		from?: ScheduleFrom;
	} | null>(null);
	const [deleting, setDeleting] = useState<MenuThread | null>(null);
	// Who may add a schedule is the host's scope, known before the page draws; the schedule
	// list loads late on a slow link (#1101 cat 22 item 3).
	const operator = useOperator();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [naming, setNaming] = useState(false);
	const archive = (on: boolean) =>
		threadMenuMutations.archive(queryClient).mutate({ id: thread.id, on });
	const done = (fn: () => void) => () => {
		onDone?.();
		fn();
	};
	const unarchive = (): Promise<unknown> =>
		archive(false).catch((e: unknown) => {
			const failed = toast({
				title: "Still archived",
				description: getErrorMessage(e),
				variant: "destructive",
				action: noticeButton("Try again", "archive-undo-again", () => {
					failed.dismiss();
					userMovedThreads(queryClient, [thread.id]);
					void unarchive();
				}),
			});
		});
	const doArchive = () => {
		const on = !thread.archivedAt;
		userMovedThreads(queryClient, [thread.id]);
		// The row leaves the list now; the list says itself where the thread is once read again.
		if (on) setArchivedNow(queryClient, thread.id, true);
		const sent = archive(on);
		// Archived for good: the page's kept row must not bring it back into the list.
		if (on)
			void sent.then(
				() => openRow.left(host, thread.id),
				() => {},
			);
		const said = on
			? toast({
					title: "Thread archived",
					action: noticeButton("Undo", "archive-undo", () => {
						setArchivedNow(queryClient, thread.id, false);
						// Its return is the reader's move too, so a list held still takes it back at once.
						userMovedThreads(queryClient, [thread.id]);
						said?.dismiss();
						// The archive itself failing is said below; there is then nothing to undo.
						void sent.then(unarchive, () => {});
					}),
				})
			: null;
		sent
			.catch((e: unknown) => {
				said?.dismiss();
				toast({
					title: on ? "Not archived" : "Still archived",
					description: getErrorMessage(e),
					variant: "destructive",
				});
			})
			.finally(() =>
				queryClient
					.invalidateQueries({ queryKey: orpc.threads.feed.key() })
					.finally(() => setArchivedNow(queryClient, thread.id, false)),
			);
	};
	const ctx: ThreadCtx = {
		id: thread.id,
		rename: done(() => (onRename ? onRename() : setRenaming(thread))),
		nameAgain: done(() => {
			setNaming(true);
			void threadMenuMutations
				.nameAgain(queryClient)
				.mutate({ id: thread.id })
				.then(
					({ outcome }) =>
						outcome !== "named" &&
						toast({
							title: "Title kept",
							description: NAME_AGAIN_WHY[outcome],
						}),
					(e: unknown) =>
						toast({
							title: "Title kept",
							description: getErrorMessage(e),
							variant: "destructive",
						}),
				)
				.finally(() => setNaming(false));
		}),
		togglePin: () => {
			onDone?.();
			return pinThread(queryClient, thread);
		},
		toggleArchive: done(doArchive),
		settle: done(() => onSettle?.()),
		unsettle: done(() => {
			// The reader moved this row back to Threads: the list applies it now (#1247 D25).
			userMovedThreads(queryClient, [thread.id]);
			onUnsettled?.(null);
			void threadMenuMutations
				.settle(queryClient)
				.mutate({ id: thread.id, settled: false })
				.then(() => onUnsettled?.(null, true))
				.catch((e: unknown) => {
					onUnsettled?.(undefined);
					toast({
						title: "Not reopened",
						description: getErrorMessage(e),
						variant: "destructive",
					});
				});
		}),
		open: done(() => void navigate(threadLink(thread))),
		openWithPanel: done(
			() =>
				void navigate({
					to: "/threads/$id",
					params: { id: thread.id },
					search: { panel: "new" },
				}),
		),
		copyTranscript: done(() => {
			// The pending copy keeps the click's permission while the transcript loads.
			void copyPending(
				allEvents(host, thread.id).then(transcriptText),
				undefined,
				{
					file: "transcript.txt",
					source: `transcript:${thread.id}`,
				},
			).then((ok) => ok && toast({ title: "Transcript copied" }));
		}),
		copyLink: done(() => {
			void copyText(threadUrl(thread)).then(
				(ok) => ok && toast({ title: "Link copied" }),
			);
		}),
		fork: done(() =>
			openNewThread({ quotes: [], references: [], forkOf: { id: thread.id } }),
		),
		aside: done(() => {
			// The thread's own page answers; from a row, open it first.
			primeAside(thread.id);
			void navigate(threadLink(thread));
		}),
		resumeLine: done(() => {
			void threadMenuMutations
				.resumeLine(queryClient)
				.mutate({ id: thread.id })
				.catch((e: unknown) =>
					toast({
						title: "Not continued",
						description: getErrorMessage(e),
						variant: "destructive",
					}),
				);
		}),
		schedule: done(() =>
			setScheduling({
				id: thread.id,
				title: thread.title ?? null,
				repositoryId: thread.repositoryId ?? null,
				from: scheduleFrom,
			}),
		),
		projectSettings: done(() => {
			if (thread.repositoryId)
				void navigate({
					to: "/projects/$id",
					params: { id: thread.repositoryId },
					hash: PROJECT_SETTINGS_ANCHOR,
				});
		}),
		remove: done(() => setDeleting(thread)),
		facts: {
			is: {
				pinned: !!thread.pinnedAt,
				archived: !!thread.archivedAt,
				live: isWorkflowLive(thread.status),
				settleable: !!onSettle && (!row || rowSettleable(thread)),
				settleLater:
					!!onSettle && row && !rowSettleable(thread) && !rowSettled(thread),
				settled: rowSettled(thread),
				naming,
				held: operator.operates && !!heldLine(thread),
				inProject: !!thread.repositoryId,
				canDelete: operator.operates,
				canSchedule: operator.managesPairing,
				scheduleLoading: operator.isPending,
			},
		},
	};
	const dialog = (
		<>
			{renaming && (
				<RenameDialog thread={renaming} onClose={() => setRenaming(null)} />
			)}
			{deleting && (
				<DeleteThreadDialog
					thread={{ id: deleting.id, title: deleting.title ?? null }}
					onClose={() => setDeleting(null)}
					// Only the open thread's header offers Delete, so the page leaves with it.
					onDeleted={() => {
						openRow.left(host, deleting.id);
						void navigate({ to: "/" });
					}}
				/>
			)}
			{scheduling && (
				<AddSchedule
					threadId={scheduling.id}
					title={scheduling.title}
					subject={
						scheduling.from?.subject ??
						(scheduling.repositoryId
							? { kind: "project", repositoryId: scheduling.repositoryId }
							: { kind: "none" })
					}
					{...(scheduling.from?.prUrl ? { prUrl: scheduling.from.prUrl } : {})}
					open
					onOpenChange={(open) => !open && setScheduling(null)}
				/>
			)}
		</>
	);
	return { ctx, dialog };
}

/** The thread's absolute link, where its route lives. */
export function threadUrl(t: MenuThread): string {
	return `${window.location.origin}/threads/${t.id}`;
}

/** The ⋯ trigger and its kit menu (220 px, down from the trigger). */
export function ThreadMenu({
	thread,
	where = "header",
	onRename,
	onSettle,
	triggerClassName,
	defaultOpen,
	page,
	scheduleFrom,
	onUnsettled,
}: {
	thread: MenuThread;
	where?: "row" | "header";
	/** The row renames in place; without it the menu asks in a dialog. */
	onRename?: () => void;
	onSettle?: () => void;
	triggerClassName?: string;
	/** Open on first draw: the design gallery's frame. */
	defaultOpen?: boolean;
	/** A phone header's own controls and their facts, folded into this menu. */
	page?: {
		controls: ThreadPageControls;
		is: { readonly [S in PageState]?: boolean };
	};
	scheduleFrom?: ScheduleFrom;
	onUnsettled?: (at: null | undefined, answered?: boolean) => void;
}) {
	const base = useThreadCtx(thread, {
		onRename,
		onSettle,
		scheduleFrom,
		onUnsettled,
		row: where === "row",
	});
	const { dialog } = base;
	const ctx: ThreadCtx = page
		? {
				...base.ctx,
				page: page.controls,
				facts: { ...base.ctx.facts, is: { ...base.ctx.facts.is, ...page.is } },
			}
		: base.ctx;
	// The open thread's header gives the keys their thread when no row has focus.
	const latest = useRef(ctx);
	latest.current = ctx;
	const ownsPage = where === "header" && !defaultOpen;
	useEffect(() => {
		if (!ownsPage) return;
		setPageSurface({ id: "thread.header", ctx: () => latest.current });
		return () => setPageSurface(null);
	}, [ownsPage]);
	return (
		<>
			<SurfaceMore
				id={where === "row" ? "thread.row" : "thread.header"}
				ctx={ctx}
				open={defaultOpen || undefined}
				trigger={
					<button
						type="button"
						aria-label="Thread actions"
						className={
							triggerClassName ??
							"flex size-6 items-center justify-center rounded-control text-text-2 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-3"
						}
						data-testid="thread-menu"
					>
						<MoreHorizontal className="size-3.5" aria-hidden />
					</button>
				}
			/>
			{dialog}
		</>
	);
}

/** The same row entries on right-click, Shift+F10, the Menu key and a long press. */
export function ThreadContextMenu({
	thread,
	onRename,
	onSettle,
	children,
}: {
	thread: MenuThread;
	onRename?: () => void;
	onSettle?: () => void;
	children: ReactElement;
}) {
	const { ctx, dialog } = useThreadCtx(thread, {
		onRename,
		onSettle,
		row: true,
	});
	return (
		<>
			<Surface id="thread.row" ctx={ctx}>
				{children}
			</Surface>
			{dialog}
		</>
	);
}

function RenameDialog({
	thread,
	onClose,
}: {
	thread: MenuThread;
	onClose: () => void;
}) {
	const rename = useRenameThread("The Rename dialog shows it");
	const [value, setValue] = useState(thread.title ?? "");
	return (
		<FormDialog
			open
			onOpenChange={(o) => !o && onClose()}
			title="Rename thread"
			submitLabel="Rename"
			submitDisabled={!value.trim()}
			dirty={value !== (thread.title ?? "")}
			onSubmit={() =>
				rename.mutateAsync({ id: thread.id, title: value.trim() })
			}
			testId="rename-dialog"
		>
			<Input
				aria-label="Thread name"
				value={value}
				onChange={(e) => setValue(e.target.value)}
			/>
		</FormDialog>
	);
}
