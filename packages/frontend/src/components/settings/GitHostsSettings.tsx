// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { codeHostNamed } from "@prismalens/config/code-hosts";
import { useState } from "react";
import { Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useGitHosts } from "@/lib/api/hooks/use-app-settings-orpc";
import { GitLogin } from "./GitLogin";
import { SourceConnectDialog } from "./SourceConnectDialog";
import { hostKind, KindIcon } from "./source-words";

export function GitHostsSettings() {
	const hosts = useGitHosts();
	const [adding, setAdding] = useState<string>();
	const refresh = () => void hosts.refetch();
	if (hosts.isPending) return <Loading rows={2} />;
	if (!hosts.data)
		return <Problem text="Could not check Git hosts." onRetry={refresh} />;
	return (
		<div className="grid gap-3">
			{hosts.isError && (
				<Problem text="Could not check Git hosts." onRetry={refresh} />
			)}
			<div className="flex justify-end">
				<Button
					variant="secondary"
					size="sm"
					disabled={hosts.isFetching}
					onClick={refresh}
				>
					{hosts.isFetching ? "Checking…" : "Refresh"}
				</Button>
			</div>
			<ul className="grid gap-px rounded-pool bg-surface-2">
				{hosts.data.map(
					({ host, access }) =>
						access && (
							<li
								key={host}
								className="flex flex-wrap items-center gap-3 px-4 py-3"
							>
								<KindIcon kind={hostKind(host)} />
								<div className="min-w-0 flex-1 basis-44">
									<h3 className="text-body text-text-1">{host}</h3>
									<p
										className="wrap-anywhere text-meta text-text-2"
										aria-live="polite"
									>
										{access.account
											? `${access.account} via ${access.via}`
											: access.fix}
									</p>
								</div>
								{!access.cli && access.state === "signed-out" && (
									<a
										className="inline-flex min-h-8 items-center text-meta text-accent hover:underline"
										href={codeHostNamed(host)?.facts.installCli}
										target="_blank"
										rel="noreferrer"
									>
										Install {codeHostNamed(host)?.facts.cli}
									</a>
								)}
								{access.cli && access.state === "signed-out" && (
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
							</li>
						),
				)}
			</ul>
			{adding && (
				<SourceConnectDialog
					open
					forHost={adding}
					onOpenChange={(open) => {
						if (!open) setAdding(undefined);
					}}
					onSaved={refresh}
				/>
			)}
		</div>
	);
}
