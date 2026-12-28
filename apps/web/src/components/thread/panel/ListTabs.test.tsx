// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PrTone } from "@prismalens/wire";
import { expect, it } from "vitest";
import { renderWithApp } from "@/test/render";
import { PullRequestsTab } from "./ListTabs";
import type { PullRequestView } from "./PullRequests";

const pr = (tone: PrTone, number: number): PullRequestView => ({
	id: `pr-${number}`,
	number,
	host: "github",
	repo: "repo",
	title: `Change ${number}`,
	url: `https://github.com/o/r/pull/${number}`,
	state: "open",
	tone,
	checks: { state: "none", total: 0, failed: 0, pending: 0 },
	review: "none",
	conflicts: false,
	source: "branch",
	fetchedAt: null,
});

it("lists pull requests by how much they need you", async () => {
	const { container } = await renderWithApp(
		<PullRequestsTab
			prs={[
				pr("draft", 1),
				pr("unknown", 2),
				pr("open", 3),
				pr("ready", 4),
				pr("attention", 5),
				pr("failing", 6),
			]}
			failed={false}
			onRetry={() => {}}
			onOpen={() => {}}
		/>,
	);
	expect(
		[...container.querySelectorAll('[data-testid="pr-row"]')].map((r) =>
			r.getAttribute("data-tone"),
		),
	).toEqual(["failing", "attention", "ready", "open", "unknown", "draft"]);
});
