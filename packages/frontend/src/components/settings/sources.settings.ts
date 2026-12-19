// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const gitHostsSignIn = define.setting({
	id: "gitHosts.signIn",
	page: "gitHosts",
	label: "Git hosts",
	sentence: "Check your sign-in for private repositories and pull requests.",
	also: "github gitlab bitbucket gh glab twg credential token",
});

export const sourcesSources = define.setting({
	id: "sources.sources",
	page: "sources",
	label: "Sources",
	sentence: "What a run reads before it starts.",
	also: "integrations github prometheus",
});

export const prFollow = define.setting({
	id: "pullRequests.follow",
	page: "pullRequests",
	anchor: "sources-pr-status-row",
	label: "Follow pull requests",
	sentence: "Show status, watch for updates and offer fixes.",
});

export const prRerun = define.setting({
	id: "pullRequests.rerun",
	page: "pullRequests",
	anchor: "sources-rerun-checks-row",
	label: "Re-run checks from PrismaLens",
	sentence: "Uses your Git host account. Requires Follow pull requests.",
});

export const prLinks = define.setting({
	id: "pullRequests.links",
	page: "pullRequests",
	anchor: "pr-links",
	label: "Open pull request links in",
	sentence: "Choose where links in a thread open.",
});

export const prDraft = define.setting({
	id: "pullRequests.draft",
	page: "pullRequests",
	anchor: "pr-draft",
	label: "Open pull requests as drafts",
	sentence: "Only affects new pull requests.",
});

export const prSettle = define.setting({
	id: "pullRequests.settle",
	page: "pullRequests",
	anchor: "pr-settle",
	label: "Settle its thread",
	sentence:
		"Saved for future merges in PrismaLens. Merging on the host leaves the thread open.",
});
