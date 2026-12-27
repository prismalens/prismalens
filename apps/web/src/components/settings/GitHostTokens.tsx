// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	GitHostView,
	TestConnectionResponse,
} from "@prismalens/wire/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { GitBranch, RefreshCw, TriangleAlert } from "lucide-react";
import { ActionButton, useActionPending } from "@/components/kit/ActionButton";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useTestConnection } from "@/lib/api/hooks";
import { useSetRepositoryCredential } from "@/lib/api/hooks/use-repositories-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { useHost } from "@/lib/host/session";
import { cn } from "@/lib/utils";
import type { ConnectionTestCtx } from "./connection-test.actions";
import type { ReplacingToken } from "./SourceConnectDialog";
import { CredentialChip, StatePill, tokenState } from "./source-words";

/** Test's answer: Connected, or why not; a healthy row keeps no time (case 7). */
function TestAnswer({
	result,
	error,
}: {
	result?: TestConnectionResponse;
	error?: unknown;
}) {
	if (error)
		return (
			<p role="status" className="text-meta text-danger">
				Test did not run: {getErrorMessage(error)}
			</p>
		);
	if (!result) return null;
	if (result.success)
		return (
			<p role="status">
				<StatePill word={{ text: "Connected", tone: "ok" }} />
			</p>
		);
	if (result.untested)
		return (
			<p role="status" className="text-meta text-text-2">
				{result.details?.join("; ") ??
					"Nothing to try yet; it stays Not tested yet."}
			</p>
		);
	return (
		<p role="status" className="text-meta text-danger">
			{(result.details?.length
				? result.details
				: [result.error ?? "Failed"]
			).join("; ")}
		</p>
	);
}

function TestButton({ connectionId }: { connectionId: string }) {
	const { orpc } = useHost();
	const test = useTestConnection();
	const ctx: ConnectionTestCtx = {
		connectionId,
		test: () => test.mutateAsync({ id: connectionId }),
		// The saved status, not the Test's own answer: pending holds until these re-read.
		reads: () => [orpc.sources.key()],
		facts: {},
	};
	const pending = useActionPending("connectionTest.run", ctx);
	return (
		<>
			<ActionButton
				action="connectionTest.run"
				ctx={ctx}
				variant="secondary"
				size="sm"
				data-testid="source-test-saved"
			>
				<RefreshCw
					className={cn("size-3.5", pending && "motion-safe:animate-spin")}
				/>
				Test
			</ActionButton>
			<span className="order-last basis-full">
				<TestAnswer result={test.data} error={test.error} />
			</span>
		</>
	);
}

/** "Pick a token": pins one stored token to each repository that names none (gap 3). */
function PickToken({ host }: { host: GitHostView }) {
	return (
		<div className="flex flex-col gap-2" data-testid="pick-token">
			{host.unpinnedRepos.map((r) => (
				<PickTokenRow key={r.repositoryId} repo={r} stored={host.stored} />
			))}
		</div>
	);
}

function PickTokenRow({
	repo: r,
	stored,
}: {
	repo: GitHostView["unpinnedRepos"][number];
	stored: GitHostView["stored"];
}) {
	const { orpc } = useHost();
	const pin = useSetRepositoryCredential();
	const queryClient = useQueryClient();
	return (
		<div className="flex flex-wrap items-center justify-between gap-2">
			<span className="min-w-0 truncate font-mono text-mono">{r.url}</span>
			<Select
				// The pick shows until the list drops this row; a refused one goes back to none.
				value={pin.isError ? "" : (pin.variables?.connectionId ?? "")}
				onValueChange={(connectionId) =>
					pin.mutate(
						{ id: r.repositoryId, connectionId },
						{
							onSuccess: () =>
								queryClient.invalidateQueries({
									queryKey: orpc.sources.key(),
								}),
						},
					)
				}
			>
				<SelectTrigger
					aria-label={`Token for ${r.url}`}
					data-testid="pick-token-select"
				>
					<SelectValue placeholder="Pick a token" />
				</SelectTrigger>
				<SelectContent>
					{stored.map((t) => (
						<SelectItem key={t.connectionId} value={t.connectionId}>
							{t.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

/** True when PrismaLens holds or reads a token for this host, so its row has details to show. */
export const hasTokens = (host: GitHostView): boolean =>
	host.stored.length > 0 || !!host.env || host.ambiguous;

/** A git host's tokens and their state; the page owns the dialogs, so none nests (OBJ-013). */
export function GitHostTokens({
	host,
	onReplace,
	onDelete,
}: {
	host: GitHostView;
	onReplace: (token: ReplacingToken) => void;
	onDelete: (connectionId: string) => void;
}) {
	return (
		<div className="flex flex-col gap-3" data-testid="host-detail">
			{host.ambiguous && (
				<>
					<div
						className="flex items-start gap-2.5 rounded-pool bg-warn/10 px-3 py-2.5 text-text-1"
						role="note"
					>
						<TriangleAlert
							className="mt-0.5 size-4 shrink-0 text-warn"
							aria-hidden
						/>
						<span className="min-w-0 wrap-anywhere">
							Two tokens and a repository with no pin. Pick the token each one
							clones with.
						</span>
					</div>
					<PickToken host={host} />
				</>
			)}
			{host.stored.length > 0 && (
				<ul className="flex flex-col divide-y divide-hairline rounded-pool bg-well-in-pool px-3">
					{host.stored.map((t) => (
						<li key={t.connectionId} className="flex flex-col gap-1.5 py-2.5">
							<div className="flex flex-wrap items-center gap-2">
								<span className="font-medium">{t.label}</span>
								<StatePill word={tokenState(t)} testId="token-state" />
							</div>
							<div className="flex flex-wrap gap-1.5">
								{t.pinnedRepos.length ? (
									t.pinnedRepos.map((r) => (
										<span
											key={r.repositoryId}
											className="inline-flex h-[22px] items-center gap-1.5 rounded-control bg-surface-3 px-2 font-mono text-mono"
										>
											<GitBranch className="size-3 text-text-2" aria-hidden />
											{r.url}
										</span>
									))
								) : (
									<span className="text-meta text-text-2">
										No repository pinned
									</span>
								)}
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<TestButton connectionId={t.connectionId} />
								<Button
									variant="text"
									size="sm"
									onClick={() =>
										onReplace({
											connectionId: t.connectionId,
											host: host.host,
											label: t.label,
										})
									}
									data-testid="host-replace-token"
								>
									Replace token
								</Button>
								<Button
									variant="danger"
									size="sm"
									onClick={() => onDelete(t.connectionId)}
									data-testid="host-delete-token"
								>
									Delete
								</Button>
							</div>
						</li>
					))}
				</ul>
			)}
			{host.env && (
				<div className="flex flex-wrap items-center gap-2">
					<CredentialChip text="From environment" />
					<code className="rounded-[4px] bg-surface-3 px-1 font-mono text-mono">
						{host.env.variable}
					</code>
				</div>
			)}
		</div>
	);
}
