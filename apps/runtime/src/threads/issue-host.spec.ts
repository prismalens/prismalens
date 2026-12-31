// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { parseIssueUrl } from "./issue-host.js";

describe("An issue's address", () => {
	it.each([
		["https://github.com/Acme/Shop/issues/12", "https://github.com/acme/shop/issues/12", "github", "acme/shop"],
		["https://github.com/acme/shop/issues/12#issuecomment-9", "https://github.com/acme/shop/issues/12", "github", "acme/shop"],
		["https://gitlab.com/acme/web/shop/-/issues/12", "https://gitlab.com/acme/web/shop/-/issues/12", "gitlab", "acme/web/shop"],
		["https://gitlab.com/acme/web/shop/-/work_items/12", "https://gitlab.com/acme/web/shop/-/issues/12", "gitlab", "acme/web/shop"],
	])("%s is one stored address, %s", (raw, url, kind, repo) => {
		expect(parseIssueUrl(raw)).toEqual({ url, kind, repo, number: 12, host: new URL(url).host });
	});

	it.each([
		"https://github.com/acme/shop/pull/12",
		"https://gitlab.com/acme/shop/-/merge_requests/12",
		"https://bitbucket.org/acme/shop/issues/12",
		"https://github.com/acme/shop/issues",
		"https://github.com/acme/shop/issues/0",
		"not a url",
	])("%s is no issue this app can link", (raw) => {
		expect(parseIssueUrl(raw)).toBeNull();
	});
});
