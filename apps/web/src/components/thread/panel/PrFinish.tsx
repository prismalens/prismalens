// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PrFinishInput, prFinishActions } from "@prismalens/wire";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useHost } from "@/lib/host/session";
import type { PullRequestView } from "./PullRequests";

const labels = {
	merge: "Merge",
	enable: "Enable auto-merge",
	disable: "Disable auto-merge",
	ready: "Ready for review",
};

const UNCONFIRMED =
	"The host has not confirmed this change. Check the result before trying again.";

export function PrFinish({
	pr,
	id,
	available = true,
}: {
	pr: PullRequestView;
	id: string;
	available?: boolean;
}) {
	const { orpc } = useHost();
	const [offer] = available ? prFinishActions(pr) : [];
	const methods = pr.mergeMethods ?? [];
	const storageKey = "pr-method:" + new URL(pr.url).host + "/" + pr.repo;
	const [method, choose] = useState<PrFinishInput["method"]>(() => {
		try {
			const last = localStorage.getItem(storageKey);
			return methods.find((m) => m === last) ?? methods[0] ?? "merge";
		} catch {
			return methods[0] ?? "merge";
		}
	});
	const [pending, confirm] = useState<PrFinishInput>();
	const key = pending?.confirmKey;
	const [direct, setDirect] = useState(false);
	const action = pending?.action ?? offer;
	const client = useQueryClient();
	const write = useMutation({
		meta: { ownError: "The confirm dialog shows it" },
		mutationFn: (input: PrFinishInput) => orpc.threads.prFinish.call(input),
		onSuccess: async (result, input) => {
			if (result.state !== "confirmed") return;
			if (
				!result.stateOnly &&
				(input.action === "merge" || input.action === "enable")
			) {
				try {
					localStorage.setItem(storageKey, input.method);
				} catch {}
			}
			await client.invalidateQueries({ queryKey: orpc.threads.key() });
		},
	});
	const { headSha, baseRef, account } = pr;
	if (!action || !headSha || !baseRef || !account) return null;
	const selecting = action === "merge" || action === "enable";
	const selected =
		pending?.method ?? (methods.includes(method) ? method : methods[0]);
	if (selecting && !selected) return null;
	const uncertain = write.data?.state === "uncertain";
	const submit = async () => {
		if (!pending) return;
		const result = await write.mutateAsync(pending);
		if (result.state === "uncertain") throw new Error(UNCONFIRMED);
	};
	// Asked only where a press can merge, or readies a draft; auto-merge otherwise acts at once.
	const asks = (next: PrFinishInput["action"]) =>
		next === "enable"
			? pr.mergeState !== "blocked" && pr.review !== "review_required"
			: next !== "disable";
	const press = (input: PrFinishInput) => {
		confirm(input);
		setDirect(!asks(input.action));
		// A failure or an unconfirmed answer opens the dialog, which holds the same key.
		if (asks(input.action)) return;
		write.mutate(input, {
			// No dialog closes to clear it, and the next offer needs its button.
			onSuccess: (result) => {
				if (result.state !== "confirmed") return;
				confirm(undefined);
				write.reset();
			},
		});
	};
	return (
		<div className="flex flex-wrap items-center gap-2 py-2">
			{selecting && (
				<Select
					disabled={!!key}
					value={selected}
					onValueChange={(value) => {
						const next = methods.find((m) => m === value);
						if (next) choose(next);
					}}
				>
					<SelectTrigger aria-label="Merge method" className="w-auto">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{methods.map((m) => (
							<SelectItem key={m} value={m}>
								{m}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
			<Button
				type="button"
				size="sm"
				disabled={write.isPending || write.data?.state === "confirmed"}
				onClick={() =>
					press({
						id,
						prId: pr.id,
						headSha,
						baseRef,
						account,
						action,
						method: selected ?? "merge",
						confirmKey: crypto.randomUUID(),
					})
				}
			>
				{labels[action]}
			</Button>
			<Confirm
				open={!!key && (!direct || write.isError || uncertain)}
				error={
					direct ? (write.error ?? (uncertain ? UNCONFIRMED : null)) : null
				}
				onOpenChange={(open) => {
					if (!open) {
						confirm(undefined);
						write.reset();
					}
				}}
				tone="plain"
				title={labels[action] + " for " + pr.repo + " #" + pr.number + "?"}
				description={
					<>
						{headSha.slice(0, 8)} into {baseRef} as {account}.{" "}
						{selecting ? "Method: " + selected + ". " : ""}
						{action === "enable"
							? "The host will merge when its requirements pass. The target branch can still change."
							: action === "merge"
								? "The host checks the revision. The target branch can still change before the merge."
								: action === "disable"
									? "The host will stop waiting to merge."
									: "Reviewers can review this change."}
					</>
				}
				confirmLabel={uncertain ? "Check result" : labels[action]}
				onConfirm={submit}
				testId="pr-finish"
			/>
		</div>
	);
}
