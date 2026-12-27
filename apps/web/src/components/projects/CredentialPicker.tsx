// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Repository } from "@prismalens/contracts";
import { MutationError } from "@/components/shared/MutationError";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useSetRepositoryCredential } from "@/lib/api/hooks/use-repositories-orpc";

const AUTO = "auto";

/** The saved token a project is pinned to, from its metadata. */
function pinOf(repo: Repository): string | null {
	const pick = repo.metadata?.credentialConnectionId;
	return typeof pick === "string" && pick ? pick : null;
}

/**
 * Auto or one saved token for the project's host (#673): drawn when two tokens match,
 * or once a token is pinned, so the pin can be changed or set back to Auto.
 */
export function CredentialPicker({ repo }: { repo: Repository }) {
	const set = useSetRepositoryCredential("The line beside the picker");
	const { credential } = repo;
	const pin = pinOf(repo);
	if (
		repo.sourceKind !== "url" ||
		!credential ||
		(credential.problem?.code !== "ambiguous" && !pin)
	)
		return null;
	const candidates = credential.problem?.candidates ?? [];
	const options =
		pin && !candidates.some((c) => c.connectionId === pin)
			? [
					...candidates,
					{
						connectionId: pin,
						label: credential.label.replace(/^token /, ""),
						fingerprint: credential.fingerprint ?? "",
					},
				]
			: candidates;
	return (
		<div className="flex flex-wrap items-center gap-2">
			{credential.problem && (
				<span
					className="text-meta text-danger"
					data-testid="project-credential-problem"
				>
					{credential.problem.message}
				</span>
			)}
			<span className="text-meta text-text-2" aria-hidden>
				Git token
			</span>
			<Select
				value={pin ?? AUTO}
				disabled={set.isPending}
				onValueChange={(v) =>
					set.mutate({ id: repo.id, connectionId: v === AUTO ? null : v })
				}
			>
				<SelectTrigger
					className="h-7 w-auto min-w-32"
					aria-label="Git token this project clones with"
					data-testid="project-credential-picker"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={AUTO}>Auto</SelectItem>
					{options.map((c) => (
						<SelectItem key={c.connectionId} value={c.connectionId}>
							{c.fingerprint ? `${c.label}, fp ${c.fingerprint}` : c.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<MutationError error={set.error} />
		</div>
	);
}
