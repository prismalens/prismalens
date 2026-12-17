// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Undo2 } from "lucide-react";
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
	/** The repo to undo in; the first one the run lists when absent. */
	repo?: string;
}) {
	const { toast } = useToast();
	const turn = useTurnChanges(runId, turnId);
	const revert = useRevert(runId);
	const send = revertOrSay(revert, toast, "Turn not undone");
	const unsaved = turn.data?.repos.some(
		(r) =>
			r.state === "unavailable" &&
			r.reason === "no-snapshot" &&
			(!repo || r.repo === repo),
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
		const said = revertToast(
			r,
			`Undid the turn's ${r.paths.length} ${r.paths.length === 1 ? "file" : "files"}`,
			"Turn not undone",
		);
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
					onClick={() =>
						void send(
							{
								repo: ok.repo,
								scope: "turn",
								turn: turnId,
								from: scoped.from,
								target: { kind: "undo", revertId: r.revertId },
								expect: {},
							},
							"Not restored",
						).then(
							(u) =>
								u &&
								toast(revertToast(u, "Turn's changes back", "Not restored")),
						)
					}
				>
					Redo
				</ToastAction>
			),
		});
	};
	return (
		<Hint
			label={
				block
					? REVERT_BLOCK_WORDS[block]
					: "Set this turn's files back to how they were before it"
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
