// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { FormDialog } from "@/components/shared/FormDialog";
import { Textarea } from "@/components/ui/textarea";
import { orpc } from "@/lib/api/orpc-client";

/** Asks for the new thread's first message, then opens it. */
export function ContinueSubagentDialog({
	runId,
	sessionId,
	title,
	onClose,
}: {
	runId: string;
	sessionId: string;
	title: string;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const start = useMutation({
		...orpc.threads.continueSubagent.mutationOptions(),
		onSettled: () =>
			queryClient.invalidateQueries({ queryKey: orpc.threads.key() }),
	});
	const navigate = useNavigate();
	const [text, setText] = useState("");
	// FormDialog admits one submit at a time and shows it pending.
	const submit = async () => {
		const { investigationId } = await start.mutateAsync({
			id: runId,
			sessionId,
			text: text.trim(),
		});
		void navigate({ to: "/threads/$id", params: { id: investigationId } });
	};
	return (
		<FormDialog
			open
			onOpenChange={(o) => !o && onClose()}
			title="Continue as thread"
			description={`A new thread starts with what "${title}" was asked, did and returned. The sub-agent and its thread stay as they are.`}
			submitLabel="Start thread"
			submitDisabled={!text.trim()}
			dirty={!!text.trim()}
			onSubmit={submit}
			testId="continue-subagent-dialog"
		>
			<Textarea
				aria-label="First message"
				placeholder="What should it do next?"
				rows={4}
				value={text}
				onChange={(e) => setText(e.target.value)}
			/>
		</FormDialog>
	);
}
