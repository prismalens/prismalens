// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { GitCredential, tokenUsernameFor } from "./git-credential.js";

const saved = (host: string | undefined, token = "tok-123") =>
	new GitCredential(
		{ source: "connection", label: "work", via: "git-host-token" },
		token,
		{ host },
	);

describe("tokenUsernameFor", () => {
	it.each([
		["github.com", "x-access-token"],
		["GitHub.com", "x-access-token"],
		["gitlab.com", "oauth2"],
		["bitbucket.org", "x-token-auth"],
		["BITBUCKET.ORG", "x-token-auth"],
		["gitlab.example.com", "oauth2"],
		["git.corp.example", "oauth2"],
	])("%s is cloned as %s", (host, user) => {
		expect(tokenUsernameFor(host)).toBe(user);
	});
});

describe("GitCredential.apiAuthorization", () => {
	it.each([
		["github.com", "https://api.github.com/user/repos?per_page=30"],
		["bitbucket.org", "https://api.bitbucket.org/2.0/user/workspaces?pagelen=100"],
		["bitbucket.org", "https://api.bitbucket.org/2.0/repositories/acme-team?pagelen=30"],
		["gitlab.com", "https://gitlab.com/api/v4/projects?membership=true"],
		["gitlab.example.com", "https://gitlab.example.com/api/v4/projects?membership=true"],
		["ghe.corp.example", "https://ghe.corp.example/api/v4/projects"],
	])("signs %s's own API at %s with a bearer token", (host, url) => {
		expect(saved(host).apiAuthorization(url)).toBe("Bearer tok-123");
	});

	it.each([
		["github.com", "https://github.com/acme/app.git", "the web origin, not the API"],
		["github.com", "http://api.github.com/user/repos", "plain http"],
		["github.com", "https://api.github.com.evil.example/user/repos", "a lookalike host"],
		["github.com", "https://api.bitbucket.org/2.0/user/workspaces", "another host's API"],
		["bitbucket.org", "https://bitbucket.org/acme-team/billing.git", "the web origin, not the API"],
		["bitbucket.org", "https://api.github.com/user/repos", "another host's API"],
		["gitlab.example.com", "https://other.example.com/api/v4/projects", "another host"],
		["gitlab.example.com", "not a url", "an address that does not parse"],
	])("never signs a request from %s's token to %s (%s)", (host, url) => {
		expect(saved(host).apiAuthorization(url)).toBeUndefined();
	});

	it("signs nothing without a token, a host, or a token source", () => {
		const url = "https://api.github.com/user/repos";
		expect(
			new GitCredential({ source: "connection", label: "work", via: "git-host-token" }, undefined, {
				host: "github.com",
			}).apiAuthorization(url),
		).toBeUndefined();
		expect(saved(undefined).apiAuthorization(url)).toBeUndefined();
		expect(
			new GitCredential({ source: "machine", label: "machine git", via: "git" }, "tok-123", {
				host: "github.com",
			}).apiAuthorization(url),
		).toBeUndefined();
	});
});
