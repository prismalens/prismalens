// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PR_HOST_TERMS } from "@prismalens/contracts";
import type { FakeRoute } from "../../__fixtures__/fake-host.js";
import type { ExtendedContractFixture } from "./contract.js";

// Bitbucket Cloud 2.0 shapes (api.bitbucket.org/2.0). Only the pull request, its
// comments, the branch ref, /user and the ?q= search are read; CI and logs are the host's page.
const SHA = "0123456789abcdef0123456789abcdef01234567";
const BB = "/2.0/repositories/team/repo";
const PR = `${BB}/pullrequests/12`;
const WEB = "https://bitbucket.org/team/repo/pull-requests/12";

const pullRequest = (over: Record<string, unknown> = {}) => ({
	id: 12,
	title: "Add retry",
	state: "OPEN",
	draft: false,
	source: {
		branch: { name: "feature" },
		commit: { hash: SHA },
		repository: { full_name: "team/repo" },
	},
	destination: { branch: { name: "main" } },
	participants: [],
	links: { html: { href: WEB } },
	...over,
});

const reviewer = (nickname: string, over: Record<string, unknown> = {}) => ({
	role: "REVIEWER",
	approved: false,
	state: null,
	user: { nickname },
	...over,
});

const comment = (
	id: number,
	nickname: string,
	raw: string,
	over: Record<string, unknown> = {},
) => ({
	id,
	user: { nickname },
	content: { raw },
	deleted: false,
	links: { html: { href: `${WEB}/_/diff#comment-${id}` } },
	...over,
});

const inline = { path: "src/retry.ts", to: 12 };

const checkRun: ExtendedContractFixture["checkRun"] = {
	id: "build-12",
	name: "test",
	state: "failing",
};

export const bitbucketContract: ExtendedContractFixture = {
	kind: "bitbucket",
	host: "bitbucket.org",
	apiBase: "https://api.bitbucket.org/2.0",
	repo: "team/repo",
	number: 12,
	branch: "feature",
	webUrl: WEB,
	parsePath: { repoParts: ["team", "repo"], number: "12" },
	otherHostPathSegments: ["cli", "cli", "pull", "14927"],
	routes: (): Record<string, FakeRoute> => ({
		[PR]: { body: pullRequest(), etag: '"p1"' },
		[`${PR}/comments`]: {
			body: {
				values: [
					comment(301, "dave", "General note"),
					comment(401, "dave", "Resolved inline note", {
						inline,
						resolution: { type: "comment_resolution" },
					}),
					comment(402, "eve", "Open inline note", { inline }),
				],
			},
		},
		[`${BB}/pullrequests`]: {
			body: {
				values: [
					{
						id: 12,
						state: "OPEN",
						updated_on: "2026-11-02T00:00:00.000Z",
						links: { html: { href: WEB } },
						source: { repository: { full_name: "team/repo" } },
					},
				],
			},
		},
	}),
	read: {
		state: "open",
		headSha: SHA,
		checks: { state: "none", total: 0, failed: 0, pending: 0 },
	},
	secondReadEtags: ['"p1"'],
	activity: [
		{ source: "comment", id: 301, login: "dave" },
		{ source: "comment", id: 401, login: "dave" },
		{ source: "comment", id: 402, login: "eve" },
	],
	reviewThreads: [
		{ id: "401", resolved: true },
		{ id: "402", resolved: false },
	],
	checkRun,
	checkLog: { step: null, unavailable: null, lastLine: "" },
	ciLinkOnly: true,
	conflictsKnown: false,
	openReview: "unknown",
	findByBranchUrl: WEB,
	terms: PR_HOST_TERMS.bitbucket,

	replyThreadId: "401",
	replyBody: "Fixed in next commit",
	expectedReply: {
		author: "dave",
		excerpt: "Fixed in next commit",
	},
	replyRoute: (_threadId, body) => ({
		[`${PR}/comments`]: { body: comment(601, "dave", body) },
	}),
	replyFailureRoute: (status, message) => ({
		[`${PR}/comments`]: { status, body: { type: "error", error: { message } } },
	}),
	headRef: "feature",
	headSha: SHA,
	headForcePushed: false,
	headRoute: (ref, sha) => ({
		[`${BB}/refs/branches/${encodeURIComponent(ref)}`]: {
			body: { target: { hash: sha } },
		},
	}),
	expectedViewer: "alice",
	viewerRoute: (login) => ({ "/2.0/user": { body: { nickname: login } } }),
	checkLogUnauthorizedRoute: {},
	checkLogNotFoundRoute: {},
	openConflictRoutes: {
		[PR]: { body: pullRequest({ participants: [reviewer("carol")] }) },
	},
	closedCleanRoutes: {
		[PR]: {
			body: pullRequest({
				state: "DECLINED",
				participants: [reviewer("eve", { state: "changes_requested" })],
			}),
		},
	},
	closedReviewStatus: "changes_requested",
	threadedReviewRoutes: {
		[`${PR}/comments`]: {
			body: {
				values: [
					comment(801, "dave", "Original discussion note", { inline }),
					comment(802, "eve", "Discussion reply note", {
						inline,
						parent: { id: 801 },
					}),
				],
			},
		},
	},
	expectedThreadLast: { author: "eve", excerpt: "Discussion reply note" },
	verdictActivityRoutes: {
		[`${PR}/comments`]: {
			body: {
				values: [
					comment(20, "dave", "Regular note"),
					comment(21, "erin", "Removed note", { deleted: true }),
				],
			},
		},
	},
	expectedVerdictActivity: [{ source: "comment", id: 20 }],
};
