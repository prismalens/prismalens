// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { probeWord } from "./SourceConnectDialog";
import { hostKind, tokenState } from "./source-words";

describe("git host words and states (#848)", () => {
	it("reads an untested check as Not tested yet", () => {
		expect(
			probeWord({
				type: "git-host-token",
				host: "git.corp.example",
				ok: false,
				untested: true,
				probes: [],
				discovered: {},
			}),
		).toEqual({ text: "Not tested yet", tone: "neutral" });
	});

	it("reads a git token's check as Token works, or No repositories when it lists none", () => {
		const git = {
			type: "git-host-token",
			host: "bitbucket.org",
			ok: true,
			probes: [],
			discovered: { repositories: 4 },
		};
		expect(probeWord(git)).toEqual({ text: "Token works", tone: "ok" });
		expect(probeWord({ ...git, discovered: { repositories: 0 } })).toEqual({
			text: "No repositories",
			tone: "warn",
		});
		expect(probeWord({ ...git, ok: false, discovered: {} })).toEqual({
			text: "Failed",
			tone: "danger",
		});
	});

	it("takes a git host's icon kind from the registry, and draws a self-managed host generically", () => {
		expect(
			["github.com", "gitlab.com", "bitbucket.org", "git.corp.example"].map(hostKind),
		).toEqual(["github", "gitlab", "bitbucket", "git"]);
	});

	it.each([
		["ACTIVE", null, "Not tested yet", "neutral"],
		["ACTIVE", "2026-10-25T00:00:00Z", "Connected", "ok"],
		["CREDENTIALS_INVALID", null, "Credential refused", "warn"],
		["REFRESH_FAILED", null, "Credential refused", "warn"],
		["TOKEN_EXPIRED", null, "Expired", "warn"],
		["ERROR", null, "Problem", "warn"],
	])("reads a %s token tested at %s as %s", (status, testedAt, text, tone) => {
		expect(tokenState({ status, testedAt })).toEqual({ text, tone });
	});
});
