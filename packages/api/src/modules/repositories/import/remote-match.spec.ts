// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { remoteKey } from "./remote-match.js";

describe("remoteKey (#1239 (c))", () => {
	it.each([
		"https://github.com/o/r",
		"https://github.com/o/r.git",
		"https://github.com/o/r/",
		"https://GitHub.com/o/r",
		"git@github.com:O/r.git",
		"ssh://git@github.com/o/R",
		"https://github.com/O/R.git/",
	])("reads %s as the same github.com repository as https://github.com/o/r", (url) => {
		expect(remoteKey(url)).toBe(remoteKey("https://github.com/o/r"));
		expect(remoteKey(url)).not.toBe(null);
	});

	it("lower-cases the host but compares the path exactly on a host other than github.com", () => {
		expect(remoteKey("https://GIT.example/Team/App")).toBe(remoteKey("https://git.example/Team/App"));
		expect(remoteKey("https://git.example/Team/app")).not.toBe(remoteKey("https://git.example/Team/App"));
		expect(remoteKey("git@git.example:Team/App.git")).toBe(remoteKey("https://git.example/Team/App"));
	});

	it("tells different repositories apart", () => {
		expect(remoteKey("https://github.com/o/r2")).not.toBe(remoteKey("https://github.com/o/r"));
		expect(remoteKey("https://gitlab.com/o/r")).not.toBe(remoteKey("https://github.com/o/r"));
	});

	it("answers null for no remote", () => {
		expect(remoteKey(null)).toBe(null);
		expect(remoteKey(undefined)).toBe(null);
		expect(remoteKey("")).toBe(null);
	});
});
