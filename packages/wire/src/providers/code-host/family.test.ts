// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { codeHosts } from "../code-hosts.ts";
import { conformance } from "../conformance/index.ts";
import type { EntryPointDef } from "../descriptor.ts";
import { builtIn } from "../registry.gen.ts";
import {
	apiBaseOf,
	applyAuth,
	type CodeHostDef,
	codeHostOf,
	fieldsOf,
	isCodeHost,
	memberOf,
	schemeOf,
} from "./family.ts";

const HOSTS = codeHosts();
const REQUIRED = Object.values(builtIn)
	.flatMap((m) => Object.values(m) as EntryPointDef[])
	.filter((e) => e.kind === "entryPoint" && e.family === "code-host" && e.required)
	.map((e) => e.id)
	.sort();
const asHost = (p: unknown) => p as CodeHostDef;
const named = (member: string) => {
	const c = HOSTS.find((h) => memberOf(h) === member);
	if (!c) throw new Error(`no code host ${member}`);
	return c;
};

conformance("code-host", HOSTS, [
	{
		id: "entry-points",
		title: "offers Git hosts and Add project",
		run: (p) => {
			expect(REQUIRED).toEqual(["projects.add", "settings.sources"]);
			expect(REQUIRED.filter((id) => !p.entryPoints.includes(id))).toEqual([]);
		},
	},
	{
		id: "api",
		title: "roots its REST API on https, with a clone user and a token page",
		run: (p) => {
			const c = asHost(p);
			expect(c.facts.api.cloud).toMatch(/^https:\/\/\S+$/);
			expect(c.facts.tokenPage).toMatch(/^https:\/\/\S+$/);
			expect(schemeOf(c).git?.user).toBeTruthy();
		},
	},
	{
		id: "token",
		title: "signs with a bearer token that is its one secret, required field",
		run: (p) => {
			const c = asHost(p);
			expect(applyAuth(schemeOf(c).apply, { token: "tok" })?.value).toBe("Bearer tok");
			expect(
				fieldsOf(c)
					.filter((f) => f.secret)
					.map((f) => [f.name, f.required]),
			).toEqual([["token", true]]);
		},
	},
]);

describe("code host family", () => {
	it("lists GitHub, GitLab, then Bitbucket", () => {
		expect(HOSTS.map((c) => memberOf(c))).toEqual(["github", "gitlab", "bitbucket"]);
	});

	it("lets exactly one member claim the hosts no member names", () => {
		expect(HOSTS.filter((c) => c.facts.claimsOtherHosts).map((c) => memberOf(c))).toEqual([
			"gitlab",
		]);
	});

	it("is recognised by its family and its host fact", () => {
		expect(HOSTS.every(isCodeHost)).toBe(true);
	});

	it.each([
		["github.com", "github"],
		["BITBUCKET.org", "bitbucket"],
		["gitlab.com", "gitlab"],
		["git.corp.example", "gitlab"],
	])("%s belongs to %s", (host, member) => {
		expect(memberOf(codeHostOf(HOSTS, host) as CodeHostDef)).toBe(member);
	});

	it("finds no member for an unnamed host when none claims other hosts", () => {
		expect(codeHostOf(HOSTS.filter((c) => !c.facts.claimsOtherHosts), "git.corp.example")).toBeUndefined();
	});

	it.each([
		["github", "github.com", "https://api.github.com"],
		["github", "ghe.corp.example", "https://ghe.corp.example/api/v3"],
		["gitlab", "gitlab.example.com", "https://gitlab.example.com/api/v4"],
		["bitbucket", "bitbucket.org", "https://api.bitbucket.org/2.0"],
		["bitbucket", "bitbucket.corp.example", "https://api.bitbucket.org/2.0"],
	])("%s on %s is rooted at %s", (member, host, base) => {
		expect(apiBaseOf(named(member), host)).toBe(base);
	});

	it("declares Bitbucket's workspace as an optional plain field after its token", () => {
		expect(
			fieldsOf(named("bitbucket")).map((f) => [f.name, f.label, f.secret, f.required]),
		).toEqual([
			["token", "Token", true, true],
			["workspace", "Workspace", false, false],
		]);
	});

	it("fills bearer, basic and header templates, and yields nothing for a missing field", () => {
		expect(applyAuth({ bearer: "{{token}}" }, { token: "t" })).toEqual({
			name: "authorization",
			value: "Bearer t",
		});
		expect(applyAuth({ basic: { user: "{{u}}", password: "{{p}}" } }, { u: "jdoe", p: "pw" })).toEqual({
			name: "authorization",
			value: `Basic ${btoa("jdoe:pw")}`,
		});
		expect(applyAuth({ header: { name: "PRIVATE-TOKEN", value: "{{token}}" } }, { token: "t" })).toEqual({
			name: "private-token",
			value: "t",
		});
		expect(applyAuth({ bearer: "{{token}}" }, {})).toBeUndefined();
	});
});
