// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { codeHostNamed } from "@prismalens/wire/config/code-hosts";
import { useState } from "react";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useDeleteConnection } from "@/lib/api/hooks";
import { useGitHosts } from "@/lib/api/hooks/use-app-settings-orpc";
import { DeleteConnectionDialog } from "./DeleteConnectionDialog";
import { GitHostTokens, hasTokens } from "./GitHostTokens";
import { GitLogin } from "./GitLogin";
import {
	type ReplacingToken,
	SourceConnectDialog,
} from "./SourceConnectDialog";
import { SourceDisplayGroup } from "./SourceDisplaySettings";
import { hostKind, KindIcon } from "./source-words";

export function GitHostsSettings() {
	const hosts = useGitHosts();
	// The host a token is added for; "" asks for the host first, as one on your own server needs.
	const [adding, setAdding] = useState<string>();
	const [replacing, setReplacing] = useState<ReplacingToken>();
	const [deleting, setDeleting] = useState<string | null>(null);
	const remove = useDeleteConnection();
	const refresh = () => void hosts.refetch();
	if (hosts.isPending) return <Loading rows={2} />;
	if (!hosts.data)
		return <Problem text="Could not check Git hosts." onRetry={refresh} />;
	return (
		<div className="grid gap-3">
			{hosts.isError && (
				<Problem text="Could not check Git hosts." onRetry={refresh} />
			)}
			<div className="flex justify-end gap-2">
				<Button
					variant="secondary"
					size="sm"
					disabled={hosts.isFetching}
					onClick={refresh}
				>
					{hosts.isFetching ? "Checking…" : "Refresh"}
				</Button>
				<Button
					variant="secondary"
					size="sm"
					onClick={() => setAdding("")}
					data-testid="git-hosts-add"
				>
					Add a token
				</Button>
			</div>
			<ul className="grid gap-px rounded-pool bg-surface-2">
				{hosts.data
					.filter((h) => h.access || hasTokens(h))
					.map((h) => {
						const { host, access } = h;
						return (
							<li
								key={host}
								className="grid gap-3 px-4 py-3"
								data-testid="git-host-row"
								data-host={host}
							>
								<div className="flex flex-wrap items-center gap-3">
									<KindIcon kind={hostKind(host)} size="title" />
									<div className="min-w-0 flex-1 basis-44">
										<h3 className="text-body text-text-1">{host}</h3>
										{access && (
											<p
												className="wrap-anywhere text-meta text-text-2"
												aria-live="polite"
											>
												{access.account
													? `${access.account} via ${access.via}`
													: access.fix}
											</p>
										)}
									</div>
									{access && !access.cli && access.state === "signed-out" && (
										<a
											className="inline-flex min-h-8 items-center text-meta text-accent hover:underline"
											href={codeHostNamed(host)?.facts.installCli}
											target="_blank"
											rel="noreferrer"
										>
											Install {codeHostNamed(host)?.facts.cli}
										</a>
									)}
									{access?.cli && access.state === "signed-out" && (
										<GitLogin cli={access.cli} onEnd={refresh} />
									)}
									<Button
										variant="text"
										size="sm"
										aria-label={`Add token for ${host}`}
										onClick={() => setAdding(host)}
									>
										Add token
									</Button>
								</div>
								{hasTokens(h) && (
									<GitHostTokens
										host={h}
										onReplace={setReplacing}
										onDelete={setDeleting}
									/>
								)}
							</li>
						);
					})}
			</ul>
			{adding !== undefined && (
				<SourceConnectDialog
					open
					forHost={adding || undefined}
					onOpenChange={(open) => {
						if (!open) setAdding(undefined);
					}}
					onSaved={refresh}
				/>
			)}
			{replacing && (
				<SourceConnectDialog
					open
					replacing={replacing}
					onOpenChange={(open) => {
						if (!open) setReplacing(undefined);
					}}
					onSaved={refresh}
				/>
			)}
			<DeleteConnectionDialog
				open={deleting !== null}
				onOpenChange={(open) => {
					if (!open) setDeleting(null);
				}}
				connectionId={deleting}
				onDelete={async () => {
					if (deleting) await remove.mutateAsync({ id: deleting });
				}}
			/>
			<SourceDisplayGroup />
		</div>
	);
}
