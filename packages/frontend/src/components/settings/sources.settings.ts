// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const gitHostsSignIn = define.setting({
	id: "gitHosts.signIn",
	page: "gitHosts",
	group: "Accounts",
	label: "Git hosts",
	sentence: "Check your sign-in for private repositories and pull requests.",
	also: "github gitlab bitbucket gh glab twg credential token",
	nav: true,
});

export const prFollow = define.setting({
	id: "pullRequests.follow",
	page: "pullRequests",
	group: "Following",
	order: 1,
	anchor: "sources-pr-status-row",
	label: "Follow pull requests",
	sentence: "Show status, watch for updates and offer fixes.",
	description:
		"Threads show their pull request's status, watch it for updates and offer fixes for failed checks.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "threads.context", path: "prStatus" },
	sensitivity: "read",
	hostOnly: true,
});

export const prRerun = define.setting({
	id: "pullRequests.rerun",
	page: "pullRequests",
	group: "Following",
	order: 2,
	anchor: "sources-rerun-checks-row",
	label: "Re-run checks from PrismaLens",
	sentence: "Uses your Git host account. Requires Follow pull requests.",
	description:
		"Failed checks can be re-run from a thread, using your git host account. Needs Follow pull requests.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "threads.context", path: "rerunChecks" },
	sensitivity: "read",
	hostOnly: true,
	needs: "pullRequests.follow",
});

export const prLinks = define.setting({
	id: "pullRequests.links",
	page: "pullRequests",
	group: "Following",
	order: 3,
	anchor: "pr-links",
	label: "Open pull request links in",
	sentence: "Choose where links in a thread open.",
	description:
		"Where pull request links in a thread open: the side panel or your browser.",
	default: { value: "panel" },
	scope: "server",
	store: { kind: "settings", key: "threads.context", path: "prLinks" },
	sensitivity: "read",
	options: [
		{ value: "panel", label: "Side panel" },
		{ value: "browser", label: "Your browser" },
	],
	hostOnly: true,
});

export const prDraft = define.setting({
	id: "pullRequests.draft",
	page: "pullRequests",
	group: "New and merged",
	order: 1,
	anchor: "pr-draft",
	label: "Open pull requests as drafts",
	sentence: "Only affects new pull requests.",
	description: "New pull requests open as drafts. A project can override it.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "threads.context", path: "prDraft" },
	sensitivity: "read",
	hostOnly: true,
	overriddenBy: "project",
});

export const prSettle = define.setting({
	id: "pullRequests.settle",
	page: "pullRequests",
	group: "New and merged",
	order: 2,
	anchor: "pr-settle",
	label: "Settle its thread",
	sentence:
		"Saved for future merges in PrismaLens. Merging on the host leaves the thread open.",
	description:
		"Merging a pull request in PrismaLens settles its thread. A project can override it; merging on the host leaves the thread open.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "threads.context", path: "prSettle" },
	sensitivity: "read",
	hostOnly: true,
	overriddenBy: "project",
});

export const sourcesHostImages = define.setting({
	id: "sources.hostImages",
	page: "gitHosts",
	group: "Pictures",
	anchor: "sources-host-images-row",
	label: "Images from the git host",
	sentence: "Project logos and owner avatars",
	also: "avatar logo image",
	description:
		"Project logos and owner avatars are fetched from the git host and kept on this machine. Off shows letters instead.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "sources.hostImages" },
	sensitivity: "read",
});
