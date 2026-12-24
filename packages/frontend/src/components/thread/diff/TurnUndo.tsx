// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Redo2, Undo2 } from "lucide-react";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { ToastAction } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import {
	REVERT_BLOCK_WORDS,
	revertOrSay,
	revertToast,
	useRevert,
	useTurnChanges,
} from "./use-scoped-changes";

/**
 * Undo one agent turn's file changes (#1101 category 16): sets every file the turn changed
 * back to its start, only while each still matches the turn's end, then offers Undo again.
 * An undone turn says so on every later read, with Redo in Undo's place.
 * The transcript's turn card (#1104) mounts it beside Open diff.
 */
export function TurnUndo({
	runId,
	turnId,
	repo,
}: {
	runId: string;
	/** The turn's snapshot id: `snapshotTurnFor` maps a transcript turn to it. */
	turnId: number;
	/** The repository whose diff is open. Undo covers the whole turn. */
	repo?: string;
}) {
	const { toast } = useToast();
	const turn = useTurnChanges(runId, turnId);
	const revert = useRevert(runId);
	const send = revertOrSay(revert, toast, "Turn not undone");
	const unsaved = turn.data?.repos.some(
		(r) => r.state === "unavailable" && r.reason === "no-snapshot",
	);
	if (unsaved)
		return (
			<span className="text-meta text-text-3">
				Can't undo: the end of this turn was not saved
			</span>
		);
	const ok = turn.data?.repos.find(
		(r) => r.state === "ok" && (!repo || r.repo === repo),
	);
	const scoped = ok?.state === "ok" ? ok.scoped : undefined;
	if (!ok || ok.state !== "ok" || !scoped || scoped.live || !turn.counts?.files)
		return null;
	const block = scoped.revert;
	// The run's first repository holds the record, whichever repository's diff is open.
	const undone = turn.data?.repos
		.map((r) => (r.state === "ok" ? r.scoped?.undone : undefined))
		.find(Boolean);
	const undid = (files: number) =>
		`Undid the turn's ${files} ${files === 1 ? "file" : "files"}`;
	const redo = (revertId: string) =>
		void send(
			{
				repo: ok.repo,
				scope: "turn",
				turn: turnId,
				from: scoped.from,
				target: { kind: "undo", revertId },
				expect: {},
			},
			"Not restored",
		).then(
			(u) => u && toast(revertToast(u, "Turn's changes back", "Not restored")),
		);
	const run = async () => {
		const r = await send({
			repo: ok.repo,
			scope: "turn",
			turn: turnId,
			from: scoped.from,
			target: { kind: "turn", seq: turnId },
			expect: {},
		});
		if (!r) return;
		const said = revertToast(r, undid(r.paths.length), "Turn not undone");
		// Redo is offered only for an undo that wrote something.
		if (r.state === "refused" || !r.paths.length) {
			toast(said);
			return;
		}
		toast({
			...said,
			action: (
				<ToastAction
					altText="Redo the turn's changes"
					onClick={() => redo(r.revertId)}
				>
					Redo
				</ToastAction>
			),
		});
	};
	if (undone)
		return (
			<span className="flex min-w-0 items-center gap-1">
				<span
					className="min-w-24 text-right text-meta leading-tight text-text-3"
					data-testid="turn-undone"
				>
					{undid(turn.counts.files)}
				</span>
				<Hint
					label={block ? REVERT_BLOCK_WORDS[block] : "Redo the turn's changes"}
				>
					<span>
						<Button
							variant="text"
							size="sm"
							disabled={!!block || revert.isPending}
							onClick={() => redo(undone)}
							data-testid="turn-redo"
						>
							<Redo2 className="size-3.5" />
							Redo
						</Button>
					</span>
				</Hint>
			</span>
		);
	return (
		<Hint
			label={
				block
					? REVERT_BLOCK_WORDS[block]
					: "Undo this turn's file changes in every repository"
			}
		>
			<span>
				<Button
					variant="text"
					size="sm"
					disabled={!!block || revert.isPending}
					onClick={() => void run()}
					data-testid="turn-undo"
				>
					<Undo2 className="size-3.5" />
					Undo
				</Button>
			</span>
		</Hint>
	);
}
