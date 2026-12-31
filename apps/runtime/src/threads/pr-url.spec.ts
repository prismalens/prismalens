// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	apiBase,
	parsePrUrl,
	prUrlsIn,
	remoteOf,
	trustedRemote,
} from "./pr-url.js";

describe("parsePrUrl", () => {
	it.each([
		[
			"https://github.com/Acme/Cart/pull/7/files?x=1#y",
			{ shape: "github", repo: "acme/cart", number: 7, url: "https://github.com/acme/cart/pull/7" },
		],
		[
			"https://gitlab.com/group/sub/proj/-/merge_requests/12",
			{ shape: "gitlab", repo: "group/sub/proj", number: 12 },
		],
		[
			"https://bitbucket.org/team/repo/pull-requests/3",
			{ shape: "bitbucket", repo: "team/repo", number: 3, url: "https://bitbucket.org/team/repo/pull-requests/3" },
		],
	])("reads %s", (url, want) => {
		expect(parsePrUrl(url)).toMatchObject(want);
	});

	it.each([
		"http://github.com/a/b/pull/1",
		"https://user:pw@github.com/a/b/pull/1",
		"https://github.com/a/b/pull/0",
		"https://github.com/a/b/pull/x",
		"https://github.com/a/b/issues/1",
		"https://github.com/a/b%2Fc/pull/1",
		"not a url",
	])("refuses %s", (url) => {
		expect(parsePrUrl(url)).toBeNull();
	});
});

describe("prUrlsIn", () => {
	it("finds each PR once in prose and markdown, trailing punctuation dropped", () => {
		const text =
			"Opened https://github.com/acme/cart/pull/7. See [it](https://github.com/acme/cart/pull/7) and **https://gitlab.com/a/b/-/merge_requests/2**, not https://github.com/acme/cart.";
		expect(prUrlsIn(text).map((p) => p.url)).toEqual([
			"https://github.com/acme/cart/pull/7",
			"https://gitlab.com/a/b/-/merge_requests/2",
		]);
	});
});

describe("trust (#1024 decision 2)", () => {
	const remotes = [
		remoteOf("r1", "https://github.com/Acme/Cart.git"),
		remoteOf("r2", "git@gitlab.example.com:ops/infra.git"),
	].filter((r) => r !== null);

	it("accepts a PR on a configured repository, case-insensitively by repo", () => {
		const pr = parsePrUrl("https://github.com/acme/cart/pull/7");
		expect(pr && trustedRemote(pr, remotes)?.repositoryId).toBe("r1");
		const mr = parsePrUrl("https://gitlab.example.com/ops/infra/-/merge_requests/1");
		expect(mr && trustedRemote(mr, remotes)?.repositoryId).toBe("r2");
	});

	it.each([
		["an unconfigured repo", "https://github.com/acme/other/pull/7"],
		["a look-alike host", "https://github.com.evil.io/acme/cart/pull/7"],
		["a sub-domain", "https://api.github.com/acme/cart/pull/7"],
	])("refuses %s", (_why, url) => {
		const pr = parsePrUrl(url);
		expect(pr && trustedRemote(pr, remotes)).toBeNull();
	});

	it("takes the API origin from the fixed mapping", () => {
		expect(apiBase({ host: "github.com", shape: "github" })).toBe("https://api.github.com");
		expect(apiBase({ host: "ghe.acme.io", shape: "github" })).toBe("https://ghe.acme.io/api/v3");
		expect(apiBase({ host: "gitlab.example.com", shape: "gitlab" })).toBe(
			"https://gitlab.example.com/api/v4",
		);
		expect(apiBase({ host: "bitbucket.org", shape: "bitbucket" })).toBe("https://api.bitbucket.org/2.0");
		expect(apiBase({ host: "bitbucket.org", shape: "other" })).toBeNull();
	});

	it("drops an ssh remote's port and trusts the request on the web host", () => {
		const remote = remoteOf("r3", "ssh://git@gitlab.example.com:2222/group/repo.git");
		expect(remote?.host).toBe("gitlab.example.com");
		const mr = parsePrUrl("https://gitlab.example.com/group/repo/-/merge_requests/7");
		expect(mr && trustedRemote(mr, remote ? [remote] : [])?.repositoryId).toBe("r3");
	});

	it.each([
		["ssh://git@ssh.github.com:443/acme/cart.git", "github.com"],
		["ssh://git@altssh.gitlab.com:443/a/b.git", "gitlab.com"],
	])("reads the ssh-over-443 remote %s as host %s", (gitUrl, host) => {
		expect(remoteOf("r", gitUrl)?.host).toBe(host);
	});

	it("keeps an https remote's port and does not trust the same repo without it", () => {
		const remote = remoteOf("r4", "https://git.example.com:8443/a/b.git");
		expect(remote?.host).toBe("git.example.com:8443");
		const mr = parsePrUrl("https://git.example.com/a/b/-/merge_requests/1");
		expect(mr && trustedRemote(mr, remote ? [remote] : [])).toBeNull();
	});

	it("reads no remote from a path that names no repository", () => {
		expect(remoteOf("x", "/home/me/folder")).toBeNull();
	});
});

describe("parsePrUrl other shape", () => {
	it("keeps the path case of a link-only forge, whose paths are case-sensitive", () => {
		expect(parsePrUrl("https://forge.example/Team/Repo/pull-requests/7")).toMatchObject({
			shape: "other",
			repo: "Team/Repo",
			number: 7,
			url: "https://forge.example/Team/Repo/pull-requests/7",
		});
	});
});
