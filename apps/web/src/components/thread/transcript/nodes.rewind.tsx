// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	authorOf,
	type CanonicalEvent,
	eachPart,
	withoutReadWholeLine,
} from "@prismalens/wire";
import { useQuery } from "@tanstack/react-query";
import { History, TriangleAlert, Undo2 } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useState,
} from "react";
import { markLook } from "@/components/kit/marks";
import {
	refusedWords,
	revertKey,
	revertOrSay,
	revertToast,
	useRevert,
} from "@/components/thread/diff/use-scoped-changes";
import type { RewindTarget } from "@/components/thread/use-rewind";
import { Button } from "@/components/ui/button";
import { notice } from "@/lib/feedback";
import { useHost } from "@/lib/host/session";
import { senderName } from "@/lib/sender";
import {
	loadThreadSchemas,
	threadSchemas,
	useThreadSchemasReady,
} from "@/lib/thread-schemas-load";
import type { TranscriptNodeProps, TranscriptNodes } from "./types";

/** What the page tells the rewind rows: which edit is the latest, and how to open its dialog. */
export interface RewindRows {
	threadId: string;
	/** The newest edit's id, when it is not undone: only it offers Undo. */
	undoable: string | null;
	undone: ReadonlySet<string>;
	restored: ReadonlySet<string>;
	open: (target: RewindTarget) => void;
}

const RowsContext = createContext<RewindRows | null>(null);

export function RewindRowsProvider({
	value,
	children,
}: {
	value: RewindRows;
	children: ReactNode;
}) {
	return <RowsContext.Provider value={value}>{children}</RowsContext.Provider>;
}

/**
 * The page's rows state from its events, as the server rules: the newest edit not undone wins
 * Undo, and an operation stays restorable while its latest restore kept paths.
 */
export function rewindRowsOf(
	events: readonly CanonicalEvent[],
): Pick<RewindRows, "undoable" | "undone" | "restored"> {
	const edits: string[] = [];
	const undone = new Set<string>();
	const restored = new Set<string>();
	for (const e of events) {
		if (e.kind === "thread_rewound") edits.push(e.rewindId);
		else if (e.kind === "rewind_undone") undone.add(e.rewindId);
		else if (e.kind === "rewind_restored") {
			if (e.kept.length) restored.delete(e.of);
			else restored.add(e.of);
		}
	}
	return {
		undoable: edits.filter((id) => !undone.has(id)).at(-1) ?? null,
		undone,
		restored,
	};
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function Rule({ children }: { children: ReactNode }) {
	return (
		<div className="flex items-center gap-3">
			<span aria-hidden className="h-px flex-1 bg-hairline" />
			{children}
			<span aria-hidden className="h-px flex-1 bg-hairline" />
		</div>
	);
}

/** A folded turn read back: muted, read-only, words only. */
function FoldedTurns({
	threadId,
	rewindId,
}: {
	threadId: string;
	rewindId: string;
}) {
	const { orpc } = useHost();
	const q = useQuery(
		orpc.threads.rewindFolded.queryOptions({
			input: { id: threadId, rewindId },
		}),
	);
	const ready = useThreadSchemasReady();
	const [schemaFailed, setSchemaFailed] = useState(false);
	const loadSchemas = useCallback(() => {
		setSchemaFailed(false);
		loadThreadSchemas().catch(() => setSchemaFailed(true));
	}, []);
	useEffect(loadSchemas, [loadSchemas]);
	const schemas = ready ? threadSchemas() : null;
	if (q.isError || (schemaFailed && !schemas))
		return (
			<p
				className="flex items-center gap-1.5 text-meta text-danger"
				data-testid="rewind-folded-failed"
			>
				Couldn't read the folded turns
				<Button
					variant="text"
					size="xs"
					onClick={() => {
						loadSchemas();
						if (q.isError) void q.refetch();
					}}
					data-testid="rewind-folded-retry"
				>
					Retry
				</Button>
			</p>
		);
	if (q.isPending || !schemas)
		return <p className="text-meta text-text-3">Loading</p>;
	const events = q.data.events.flatMap((raw) => {
		const p = schemas.CanonicalEventSchema.safeParse(raw);
		return p.success ? [p.data] : [];
	});
	// From before messages recorded their origin, only the inbound event names a schedule or a PR.
	const senders = new Map(
		events.flatMap((e) =>
			e.kind === "message_inbound"
				? [
						[
							e.messageId,
							e.from?.name ?? markLook("inbound", e.source).word ?? e.source,
						] as const,
					]
				: [],
		),
	);
	const lines = events.flatMap((e, i) => {
		if (e.kind === "operator_message" && !e.hidden)
			return eachPart(e).map((m, j) => ({
				key: `${i}-${j}`,
				who:
					(authorOf(m) === "you" && m.messageId && senders.get(m.messageId)) ||
					senderName(m),
				text: withoutReadWholeLine(m.text),
			}));
		if (e.kind === "agent_step" && e.text.trim())
			return [{ key: `${i}`, who: "Agent", text: e.text.trim() }];
		return [];
	});
	if (!lines.length)
		return (
			<p className="text-meta text-text-3">No words in the folded turns</p>
		);
	return (
		<ul
			className="space-y-2 rounded-control bg-surface-2 p-3 text-body text-text-3"
			data-testid="rewind-folded"
		>
			{lines.map((l) => (
				<li key={l.key} className="whitespace-pre-wrap break-words">
					<span className="text-meta">{l.who}: </span>
					{l.text}
				</li>
			))}
		</ul>
	);
}

/** "Edited · 3 turns folded · Show · Undo" where the edit cut the thread back (#1193). */
function RewoundRow({ event }: TranscriptNodeProps) {
	const e = event as Extract<CanonicalEvent, { kind: "thread_rewound" }>;
	const rows = useContext(RowsContext);
	const [shown, setShown] = useState(false);
	const undone = rows?.undone.has(e.rewindId) ?? false;
	const turns = e.turns ?? 0;
	return (
		<div
			className="space-y-2"
			data-testid="rewind-fold"
			data-undone={undone || undefined}
		>
			<Rule>
				<span className="flex items-center gap-1.5 text-meta text-text-3">
					<History aria-hidden className="size-3.5 shrink-0" />
					<span>
						{undone ? "Edit undone" : "Edited"} · {plural(turns, "turn")} folded
						{e.reverted.length > 0 &&
							` · ${plural(e.reverted.length, "file")} set back`}
					</span>
					{rows && (
						<Button
							variant="text"
							size="xs"
							onClick={() => setShown((s) => !s)}
							aria-expanded={shown}
							data-testid="rewind-fold-show"
						>
							{shown ? "Hide" : "Show"}
						</Button>
					)}
					{rows?.undoable === e.rewindId && (
						<Button
							variant="text"
							size="xs"
							onClick={() =>
								rows.open({ mode: "undo", rewindId: e.rewindId, turns })
							}
							data-testid="rewind-fold-undo"
						>
							<Undo2 aria-hidden />
							Undo
						</Button>
					)}
				</span>
			</Rule>
			{shown && rows && (
				<FoldedTurns threadId={rows.threadId} rewindId={e.rewindId} />
			)}
		</div>
	);
}

function TurnRevertedRow({ event }: TranscriptNodeProps) {
	const e = event as Extract<CanonicalEvent, { kind: "turn_reverted" }>;
	const rows = useContext(RowsContext);
	const revert = useRevert(rows?.threadId ?? "");
	const result = e.result;
	const restoredAll =
		revert.data?.state === "done" && !revert.data.kept?.length;
	if (result.state === "refused")
		return (
			<Rule>
				<span className="wrap-anywhere text-meta text-text-2">
					Turn {e.turn} not undone. {refusedWords(result)}
				</span>
			</Rule>
		);
	return (
		<Rule>
			<span className="text-meta text-text-2">
				Undid {plural(result.paths.length, "file")} from turn {e.turn}
			</span>
			{rows && result.paths.length > 0 && (
				<Button
					variant="text"
					size="xs"
					disabled={revert.isPending || restoredAll}
					onClick={async () => {
						const input = {
							repo: e.repo,
							from: e.from,
							scope: "turn" as const,
							turn: e.turn,
							target: { kind: "undo" as const, revertId: result.revertId },
							expect: {},
						};
						const restored = await revertOrSay(
							rows.threadId,
							revert,
							notice,
							"Not restored",
						)(input);
						if (restored)
							notice(
								revertToast(
									restored,
									"Turn's changes back",
									"Not restored",
									revertKey(rows.threadId, input),
								),
							);
					}}
				>
					{restoredAll ? "Restored" : "Redo"}
				</Button>
			)}
		</Rule>
	);
}

function UndoneRow({ event }: TranscriptNodeProps) {
	const e = event as Extract<CanonicalEvent, { kind: "rewind_undone" }>;
	return (
		<Rule>
			<span className="text-meta text-text-3" data-testid="rewind-undone">
				Edit undone · {plural(e.restored.length, "file")} restored
				{e.kept.length > 0 && `, ${e.kept.length} kept`}
			</span>
		</Rule>
	);
}

/** A rewind, undo or restore cut off by a restart: its files may be half written (#1193 R16). */
function InterruptedRow({ event }: TranscriptNodeProps) {
	const e = event as Extract<CanonicalEvent, { kind: "rewind_interrupted" }>;
	const rows = useContext(RowsContext);
	const restored = rows?.restored.has(e.op) ?? false;
	return (
		<div
			className="flex flex-wrap items-center gap-1.5 text-meta text-text-2"
			data-testid="rewind-interrupted"
		>
			<TriangleAlert aria-hidden className="size-3.5 shrink-0 text-warn" />
			<span>
				Rewind interrupted · {plural(e.written.length, "file")} may have changed
				{restored && " · restored"}
			</span>
			{rows && !restored && (
				<Button
					variant="text"
					size="xs"
					onClick={() => rows.open({ mode: "restore", op: e.op })}
					data-testid="rewind-interrupted-restore"
				>
					Restore
				</Button>
			)}
		</div>
	);
}

function RestoredRow({ event }: TranscriptNodeProps) {
	const e = event as Extract<CanonicalEvent, { kind: "rewind_restored" }>;
	return (
		<Rule>
			<span className="text-meta text-text-3" data-testid="rewind-restored">
				Restored from the backup · {plural(e.restored.length, "file")}
				{e.kept.length > 0 && `, ${e.kept.length} kept`}
			</span>
		</Rule>
	);
}

/** Edit-and-rewind's markers (#1193). */
export const rewindNodes = {
	thread_rewound: { Node: RewoundRow },
	turn_reverted: { Node: TurnRevertedRow },
	rewind_undone: { Node: UndoneRow },
	rewind_interrupted: { Node: InterruptedRow },
	rewind_restored: { Node: RestoredRow },
} satisfies TranscriptNodes;
