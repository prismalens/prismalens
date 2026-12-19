// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** #1192 item 2: one PR has one canonical stored URL, whatever case its owner and repo were typed in. */
import { describe, expect, it } from "vitest";
import { parsePrUrl } from "./pr-url.js";

describe("parsePrUrl canonical key (#1192 item 2)", () => {
	it.each([
		[
			"github",
			"https://github.com/PrismaLens/PrismaLens/pull/10",
			"https://github.com/prismalens/prismalens/pull/10",
			"prismalens/prismalens",
		],
		[
			"gitlab",
			"https://gitlab.com/Gitlab-Org/Cli/-/merge_requests/1500",
			"https://gitlab.com/gitlab-org/cli/-/merge_requests/1500",
			"gitlab-org/cli",
		],
		[
			"bitbucket",
			"https://bitbucket.org/Acme/Widgets/pull-requests/7",
			"https://bitbucket.org/acme/widgets/pull-requests/7",
			"acme/widgets",
		],
	])("%s: a mixed-case address parses to the lower-case url and repo", (kind, mixed, lower, repo) => {
		const got = parsePrUrl(mixed);
		expect(got?.shape).toBe(kind);
		expect(got?.url).toBe(lower);
		expect(got?.repo).toBe(repo);
		expect(parsePrUrl(lower)?.url).toBe(lower);
	});

	it("keeps the host's own case-insensitive scheme and host, and the number, untouched", () => {
		expect(parsePrUrl("HTTPS://GitHub.com/Owner/Repo/pull/10")).toMatchObject({
			url: "https://github.com/owner/repo/pull/10",
			shape: "github",
			host: "github.com",
			number: 10,
		});
	});
});
