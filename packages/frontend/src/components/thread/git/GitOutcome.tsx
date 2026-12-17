// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GitResult } from "@prismalens/contracts";
import { useContext, useState } from "react";
import { DestructiveConfirm } from "@/components/shared/DestructiveConfirm";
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
import { getErrorMessage } from "@/lib/get-error-message";
import { SendTurn } from "../send-turn";

export function GitOutcome({
	result,
	retry,
	abort,
	close,
}: {
	result?: GitResult;
	retry: () => void;
	abort?: (sha: string) => Promise<void>;
	close: () => void;
}) {
	const send = useContext(SendTurn);
	const [error, setError] = useState("");
	const [confirm, setConfirm] = useState(false);
	const [sending, setSending] = useState(false);

	const comparison = result?.comparison;
	const files = result?.conflicts ?? comparison?.files;
	const sha = result?.mergeHead;
	if (confirm && sha && abort)
		return (
			<DestructiveConfirm
				open
				title="Abort merge?"
				description="Git will discard conflict resolutions and return to the commit before the merge."
				confirmLabel="Abort merge"
				onOpenChange={(open) => setConfirm(open)}
				onConfirm={() => abort(sha)}
			/>
		);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && result && !sending) close();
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
								void send(
									"Resolve the conflicts in " +
										result.conflicts
											?.map((file) => JSON.stringify(file))
											.join(", ") +
										". Keep both sides' intent, run the tests and finish the operation.",
								)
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
					{error && <p role="alert">{error}</p>}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
