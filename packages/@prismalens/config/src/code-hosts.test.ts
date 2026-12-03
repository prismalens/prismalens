// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	apiBaseOf,
	applyAuth,
	CODE_HOSTS,
	codeHostFor,
	codeHostNamed,
	codeHostOrder,
	fieldsOf,
	memberOf,
	schemeOf,
} from "./code-hosts.js";

const member = (name: string) => {
	const c = CODE_HOSTS.find((m) => memberOf(m) === name);
	if (!c) throw new Error(`no code host member ${name}`);
	return c;
};

describe("CODE_HOSTS", () => {
	it("lists GitHub, GitLab, then Bitbucket", () => {
		expect(CODE_HOSTS.map((c) => memberOf(c))).toEqual(["github", "gitlab", "bitbucket"]);
	});

	it("names each member's cloud host", () => {
		expect(CODE_HOSTS.map((c) => c.facts.host)).toEqual(["github.com", "gitlab.com", "bitbucket.org"]);
	});

	it("offers each member on Sources and on Add project", () => {
		expect(CODE_HOSTS.map((c) => [...c.entryPoints].sort())).toEqual([
			["projects.add", "settings.sources"],
			["projects.add", "settings.sources"],
			["projects.add", "settings.sources"],
		]);
	});
});

describe("codeHostFor", () => {
	it.each([
		["github.com", "github"],
		["GitHub.com", "github"],
		["gitlab.com", "gitlab"],
		["bitbucket.org", "bitbucket"],
		["BITBUCKET.ORG", "bitbucket"],
	])("%s belongs to %s", (host, name) => {
		expect(memberOf(codeHostFor(host))).toBe(name);
	});

	it("gives a host no member names to GitLab, which claims other hosts", () => {
		expect(memberOf(codeHostFor("gitlab.example.com"))).toBe("gitlab");
		expect(memberOf(codeHostFor("git.corp.example"))).toBe("gitlab");
	});
});

describe("codeHostNamed and codeHostOrder", () => {
	it("finds a member only by its own cloud host", () => {
		expect(codeHostNamed("Bitbucket.org")?.id).toBe("code-host.bitbucket");
		expect(codeHostNamed("gitlab.example.com")).toBeUndefined();
	});

	it("orders hosts by the registry, with every other host last", () => {
		expect(["bitbucket.org", "gitlab.example.com", "github.com", "gitlab.com"].sort((a, b) => codeHostOrder(a) - codeHostOrder(b))).toEqual([
			"github.com",
			"gitlab.com",
			"bitbucket.org",
			"gitlab.example.com",
		]);
		expect(codeHostOrder("gitlab.example.com")).toBe(Number.MAX_SAFE_INTEGER);
	});
});

describe("apiBaseOf", () => {
	it.each([
		["github", "github.com", "https://api.github.com"],
		["github", "ghe.corp.example", "https://ghe.corp.example/api/v3"],
		["gitlab", "gitlab.com", "https://gitlab.com/api/v4"],
		["gitlab", "gitlab.example.com", "https://gitlab.example.com/api/v4"],
		["bitbucket", "bitbucket.org", "https://api.bitbucket.org/2.0"],
	])("%s on %s is rooted at %s", (name, host, base) => {
		expect(apiBaseOf(member(name), host)).toBe(base);
	});
});

describe("fieldsOf", () => {
	it("gives GitHub and GitLab one secret required token", () => {
		for (const name of ["github", "gitlab"])
			expect(fieldsOf(member(name)).map((f) => [f.name, f.secret, f.required])).toEqual([["token", true, true]]);
	});

	it("gives Bitbucket a secret required token and an optional plain workspace", () => {
		expect(fieldsOf(member("bitbucket")).map((f) => [f.name, f.label, f.secret, f.required])).toEqual([
			["token", "Token", true, true],
			["workspace", "Workspace", false, false],
		]);
	});

	it("carries the workspace field's placeholder for the form", () => {
		expect(fieldsOf(member("bitbucket"))[1]?.placeholder).toBe("acme");
	});
});

describe("schemeOf and applyAuth", () => {
	it("signs every member's request with a bearer token", () => {
		for (const c of CODE_HOSTS)
			expect(applyAuth(schemeOf(c).apply, { token: "tok" })).toEqual({
				name: "authorization",
				value: "Bearer tok",
			});
	});

	it("yields nothing when the token is missing", () => {
		expect(applyAuth(schemeOf(member("github")).apply, {})).toBeUndefined();
		expect(applyAuth(schemeOf(member("bitbucket")).apply, { workspace: "acme" })).toBeUndefined();
	});

	it("fills a basic template with the user and password base64-encoded", () => {
		expect(applyAuth({ basic: { user: "{{user}}", password: "{{token}}" } }, { user: "jdoe", token: "p4ss" })).toEqual({
			name: "authorization",
			value: `Basic ${btoa("jdoe:p4ss")}`,
		});
	});

	it("fills a header template under a lower-cased name", () => {
		expect(applyAuth({ header: { name: "PRIVATE-TOKEN", value: "{{token}}" } }, { token: "tok" })).toEqual({
			name: "private-token",
			value: "tok",
		});
	});

	it("yields nothing for a basic template whose password is missing", () => {
		expect(applyAuth({ basic: { user: "{{user}}", password: "{{token}}" } }, { user: "jdoe" })).toBeUndefined();
	});
});
