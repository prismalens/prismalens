// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitResult } from "@prismalens/contracts";
import { useContext, useState } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { compose } from "@/lib/compose";
import { getErrorMessage } from "@/lib/get-error-message";
import { SendTurn } from "../send-turn";
import { useGitAction } from "./use-git-action";

export function GitOutcome({
	result,
	retry,
	abort,
	close,
}: {
	result?: GitResult;
	retry: () => void;
	abort?: {
		id: string;
		repository?: string;
		head: string;
		expectedHead?: string;
	};
	close: () => void;
}) {
	const send = useContext(SendTurn);
	const runGitAction = useGitAction();
	const [error, setError] = useState("");
	const [confirm, setConfirm] = useState(false);
	const [sending, setSending] = useState(false);

	const prompt = result?.conflicts
		? "Resolve the conflicts in " +
			result.conflicts?.map((file) => JSON.stringify(file)).join(", ") +
			". Keep both sides' intent, run the tests and finish the operation."
		: "";
	const comparison = result?.comparison;
	const files = result?.conflicts ?? comparison?.files;
	const attempt = result?.mergeAttempt;
	const sha = attempt && result?.mergeHead;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && result && !sending && !confirm) close();
			}}
		>
			<DialogContent className="flex flex-col overflow-hidden">
				<DialogHeader>
					<DialogTitle>
						{result?.error
							? "Git action failed"
							: (result?.message ?? "Working...")}
					</DialogTitle>
					<DialogDescription>
						{result?.error
							? result.message
							: comparison
								? "< Local " +
									comparison.local.slice(0, 8) +
									" / > Remote " +
									comparison.remote.slice(0, 8)
								: result?.conflicts
									? "Choose how to handle the conflicting files."
									: "Checking the repository."}
					</DialogDescription>
				</DialogHeader>
				<DialogBody>
					{comparison && (
						<pre className="break-all whitespace-pre-wrap text-meta">
							{comparison.commits || "No commits differ."}
						</pre>
					)}
					{files && (
						<>
							<p>
								{files.length} {result?.conflicts ? "conflicting" : "changed"}{" "}
								files
							</p>
							<ul className="break-all text-body">
								{files.map((path) => (
									<li key={path}>{path}</li>
								))}
							</ul>
						</>
					)}
				</DialogBody>
				<DialogFooter>
					<Button
						variant="secondary"
						disabled={!result || sending}
						onClick={close}
					>
						Close
					</Button>
					{result?.error && <Button onClick={retry}>Retry</Button>}
					{sha && abort && (
						<Button
							variant="secondary"
							disabled={sending}
							onClick={() => setConfirm(true)}
						>
							Abort merge
						</Button>
					)}
					{result?.conflicts && (
						<Button
							disabled={sending || !send}
							onClick={() => {
								if (!send) return;
								setSending(true);
								void send(prompt)
									.then(close)
									.catch((e) => {
										setError(getErrorMessage(e));
										setSending(false);
									});
							}}
						>
							Ask the agent to resolve
						</Button>
					)}
					{result?.conflicts && (
						<Button
							variant="text"
							disabled={sending}
							onClick={() => {
								close();
								compose(prompt);
							}}
						>
							Edit first
						</Button>
					)}
					{error && <p role="alert">{error}</p>}
				</DialogFooter>
				{confirm && sha && abort && (
					<Confirm
						open
						title="Abort merge?"
						description="Git will discard conflict resolutions and return to the commit before the merge."
						confirmLabel="Abort merge"
						onOpenChange={setConfirm}
						onConfirm={async () => {
							const { id, repository, head, expectedHead } = abort;
							const outcome = await runGitAction({
								id,
								repository,
								command: {
									action: "abort",
									head,
									expectedHead,
									mergeHead: sha,
									mergeAttempt: attempt,
								},
							});
							if (outcome.error) throw new Error(outcome.message);
							toast({ title: outcome.message });
							close();
						}}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
