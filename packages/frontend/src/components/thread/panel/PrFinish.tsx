// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PrFinishInput, prFinishActions } from "@prismalens/contracts";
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
import { orpc } from "@/lib/api/orpc-client";
import type { PullRequestView } from "./PullRequests";

const labels = {
	merge: "Merge",
	enable: "Enable auto-merge",
	disable: "Disable auto-merge",
	ready: "Ready for review",
};

export function PrFinish({ pr, id }: { pr: PullRequestView; id: string }) {
	const [action] = prFinishActions(pr);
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
	const [key, confirm] = useState<string>();
	const client = useQueryClient();
	const write = useMutation({
		mutationFn: (input: PrFinishInput) => orpc.threads.prFinish.call(input),
		onSuccess: async (result, input) => {
			if (result.state !== "confirmed") return;
			if (input.action === "merge" || input.action === "enable") {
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
	const selected = methods.includes(method) ? method : methods[0];
	if (selecting && !selected) return null;
	const uncertain = write.data?.state === "uncertain";
	const submit = async () => {
		if (!key) return;
		const result = await write.mutateAsync({
			id,
			prId: pr.id,
			headSha,
			baseRef,
			account,
			action,
			method: selected ?? "merge",
			confirmKey: key,
		});
		if (result.state === "uncertain")
			throw new Error(
				"The host has not confirmed this change. Check the result before trying again.",
			);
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
				onClick={() => confirm(crypto.randomUUID())}
			>
				{labels[action]}
			</Button>
			<Confirm
				open={!!key}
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
							? "The host will merge when its requirements pass."
							: action === "merge"
								? "The host will merge this revision now."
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
