// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	GitCredentialDisplay,
	ProjectPlace,
	Repository,
} from "@prismalens/wire/schemas";
import {
	shownRepoName,
	shownRepoUrl,
	UNSHOWN_REPO,
} from "../../agents/harness/git-credential.js";
import { displayNameFor } from "../../agents/harness/repo-source.service.js";
import type { Repository as PrismaRepository } from "../../store/index.js";
import { isGrouped } from "../../threads/thread-roots.js";
import { placeOf, remoteName } from "./project-place.js";
import { signView } from "./project-sign.js";
import type { IconView } from "./repository-icon.service.js";

/** A legacy row's fullName was derived from its address and may hold the same credential (#938). */
export function shownFullName(
	repo: Pick<PrismaRepository, "sourceKind" | "url" | "fullName">,
	url = shownRepoUrl(repo.sourceKind, repo.url),
): string {
	if (url === repo.url) return shownRepoName(repo.sourceKind, repo.fullName);
	if (url === UNSHOWN_REPO) return UNSHOWN_REPO;
	try {
		return displayNameFor("url", url);
	} catch {
		return UNSHOWN_REPO;
	}
}

/** Where its code is; a git URL has no folder here, so its address says it. */
export async function placeFor(
	repo: Pick<PrismaRepository, "sourceKind" | "url" | "syncBranch">,
): Promise<ProjectPlace> {
	if (repo.sourceKind === "folder") return placeOf(repo.url);
	const remote = remoteName(repo.url);
	return {
		state: "here",
		branch: repo.syncBranch,
		...(remote ? { remote } : {}),
	};
}

/** A row with the credential its next git call would use, worked out at read time (#673). */
export async function serializeRepository(
	{
		members,
		...repo
	}: PrismaRepository & {
		members?: { path: string; ignored: boolean }[];
	},
	credentialFor: (repo: PrismaRepository) => Promise<GitCredentialDisplay>,
	iconFor?: (repo: PrismaRepository) => IconView,
): Promise<Repository> {
	const url = shownRepoUrl(repo.sourceKind, repo.url);
	const icon = iconFor?.(repo);
	const several =
		members && isGrouped({ ...repo, members })
			? members.filter((m) => !m.ignored).length
			: undefined;
	const {
		iconKey: _key,
		iconCheckedAt: _checked,
		// The project settings route serves these, with who may change them.
		overrides: _overrides,
		settingsRevision: _revision,
		missingAt,
		...row
	} = repo;
	return {
		...row,
		...(icon ? { ...icon, iconUrl: undefined } : {}),
		...signView({ ...repo, fullName: shownFullName(repo, url) }, icon?.iconUrl),
		place: await placeFor(repo),
		...(several ? { repositories: several } : {}),
		...(missingAt ? { missing: true } : {}),
		url,
		fullName: shownFullName(repo, url),
		createdAt: repo.createdAt.toISOString(),
		updatedAt: repo.updatedAt.toISOString(),
		syncedAt: repo.syncedAt?.toISOString() ?? null,
		metadata:
			typeof repo.metadata === "string"
				? (JSON.parse(repo.metadata) as Record<string, unknown>)
				: (repo.metadata as Record<string, unknown> | null),
		credential: await credentialFor(repo),
	} as Repository;
}
