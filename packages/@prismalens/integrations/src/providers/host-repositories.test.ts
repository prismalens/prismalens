// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CODE_HOSTS, memberOf } from "@prismalens/config/code-hosts";
import {
	HostAnswerError,
	HostFieldNeeded,
	listHostRepositories,
	verifyHostToken,
} from "./host-repositories.js";

const fixture = (name: string): unknown =>
	JSON.parse(
		readFileSync(join(__dirname, "__fixtures__", "host-repositories", name), "utf8"),
	);

/** A host name the registry resolves to `member`: its cloud host, else a self-managed one. */
const hostOf = (member: string): string =>
	CODE_HOSTS.find((c) => memberOf(c) === member)?.facts.host ?? "";

/** An answer shaped like each member's listing, so a lister reads it without throwing. */
const emptyAnswer = (url: string): unknown =>
	url.startsWith("https://api.bitbucket.org/2.0/user/workspaces")
		? fixture("bitbucket-user-workspaces.json")
		: url.startsWith("https://api.bitbucket.org/2.0/repositories/")
			? { values: [] }
			: [];

describe("the URLs each host is asked for", () => {
	it("GitHub asks for the newest pushes first, and a search reads a page of 100", async () => {
		const get = vi.fn(async () => []);
		await listHostRepositories("github.com", get);
		await listHostRepositories("github.com", get, { search: "checkout", page: 2 });
		expect(get.mock.calls).toEqual([
			[
				"https://api.github.com/user/repos?per_page=30&page=1&sort=pushed&direction=desc&affiliation=owner%2Ccollaborator%2Corganization_member",
			],
			[
				"https://api.github.com/user/repos?per_page=100&page=1&sort=pushed&direction=desc&affiliation=owner%2Ccollaborator%2Corganization_member",
			],
		]);
	});

	it("GitLab, self-managed, asks for membership by last activity and passes the search", async () => {
		const get = vi.fn(async () => []);
		await listHostRepositories("gitlab.example.com", get, { search: "inv" });
		expect(get.mock.calls).toEqual([
			[
				"https://gitlab.example.com/api/v4/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=30&page=1&search=inv",
			],
		]);
	});

	it("Bitbucket with a workspace asks that workspace once, newest first, with no role filter", async () => {
		const get = vi.fn(async () => ({ values: [] }));
		await listHostRepositories("bitbucket.org", get, {
			fields: { workspace: "acme-team" },
			page: 2,
			search: 'bill"ing',
		});
		expect(get.mock.calls).toEqual([
			[
				"https://api.bitbucket.org/2.0/repositories/acme-team?sort=-updated_on&pagelen=30&page=2&q=name+%7E+%22billing%22",
			],
		]);
	});

	it("Bitbucket without a workspace lists the workspaces, then each one as a member", async () => {
		const get = vi.fn(async (url: string) =>
			url.includes("/user/workspaces")
				? fixture("bitbucket-user-workspaces.json")
				: { values: [] },
		);
		await listHostRepositories("bitbucket.org", get);
		expect(get.mock.calls).toEqual([
			["https://api.bitbucket.org/2.0/user/workspaces?pagelen=100"],
			["https://api.bitbucket.org/2.0/repositories/acme-team?sort=-updated_on&pagelen=30&page=1&role=member"],
			["https://api.bitbucket.org/2.0/repositories/side-project?sort=-updated_on&pagelen=30&page=1&role=member"],
		]);
	});

	it("Bitbucket reads at most ten workspaces", async () => {
		const workspaces = Array.from({ length: 12 }, (_, i) => ({
			type: "workspace_access",
			workspace: { slug: `ws-${i}` },
		}));
		const get = vi.fn(async (url: string) =>
			url.includes("/user/workspaces") ? { values: workspaces } : { values: [] },
		);
		await listHostRepositories("bitbucket.org", get);
		expect(get).toHaveBeenCalledTimes(11);
		expect(get).toHaveBeenLastCalledWith(
			"https://api.bitbucket.org/2.0/repositories/ws-9?sort=-updated_on&pagelen=30&page=1&role=member",
		);
	});
});

describe("verifyHostToken is the same listing Add project shows", () => {
	it.each(CODE_HOSTS.map((c) => memberOf(c)))(
		"%s: verifying a token requests exactly the URLs the first page of discovery requests",
		async (member) => {
			const host = hostOf(member);
			const discovered = vi.fn(async (url: string) => emptyAnswer(url));
			const verified = vi.fn(async (url: string) => emptyAnswer(url));
			await listHostRepositories(host, discovered, { page: 1 });
			await verifyHostToken(host, verified);
			expect(discovered.mock.calls.length).toBeGreaterThan(0);
			expect(verified.mock.calls).toEqual(discovered.mock.calls);
		},
	);

	it("Bitbucket: verifying with a workspace requests the same single workspace as discovery", async () => {
		const fields = { workspace: "acme-team" };
		const discovered = vi.fn(async () => ({ values: [] }));
		const verified = vi.fn(async () => ({ values: [] }));
		await listHostRepositories("bitbucket.org", discovered, { page: 1, fields });
		await verifyHostToken("bitbucket.org", verified, fields);
		expect(verified.mock.calls).toEqual([
			["https://api.bitbucket.org/2.0/repositories/acme-team?sort=-updated_on&pagelen=30&page=1"],
		]);
		expect(verified.mock.calls).toEqual(discovered.mock.calls);
	});
});

describe("listHostRepositories against recorded answers", () => {
	it("GitHub /user/repos: an http avatar and a row without a clone URL are dropped", async () => {
		const get = vi.fn(async () => fixture("github-user-repos.json"));
		const page = await listHostRepositories("github.com", get);
		expect(get).toHaveBeenCalledWith(expect.stringContaining("https://api.github.com/user/repos?"));
		expect(page.hasMore).toBe(false);
		expect(page.repositories).toEqual([
			{
				fullName: "acme/checkout-api",
				url: "https://github.com/acme/checkout-api.git",
				private: true,
				pushedAt: "2026-11-05T18:21:09Z",
				description: "Payments and carts",
				ownerAvatarUrl: "https://avatars.githubusercontent.com/u/9919?v=4",
			},
			{
				fullName: "octo/dotfiles",
				url: "https://github.com/octo/dotfiles.git",
				private: false,
				pushedAt: "2026-10-30T09:00:00Z",
				description: undefined,
				ownerAvatarUrl: undefined,
			},
		]);
	});

	it("a GitHub search filters the repos the token can see, never all of GitHub", async () => {
		const get = vi.fn(async () => fixture("github-user-repos.json"));
		const page = await listHostRepositories("github.com", get, { search: "CHECKOUT" });
		expect(get).toHaveBeenCalledOnce();
		expect(get).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/api\.github\.com\/user\/repos\?per_page=100&page=1/));
		expect(page.repositories.map((r) => r.fullName)).toEqual(["acme/checkout-api"]);
		expect(page.hasMore).toBe(false);
	});

	it("a GitHub search reads up to three full pages and pages the matches", async () => {
		const row = (n: number) => ({
			full_name: `acme/svc-${n}`,
			clone_url: `https://github.com/acme/svc-${n}.git`,
			pushed_at: null,
		});
		const get = vi.fn(async (url: string) => {
			const page = Number(new URL(url).searchParams.get("page"));
			return Array.from({ length: 100 }, (_, i) => row((page - 1) * 100 + i));
		});
		const first = await listHostRepositories("github.com", get, { search: "svc" });
		expect(get).toHaveBeenCalledTimes(3);
		expect(first.repositories).toHaveLength(30);
		expect(first.hasMore).toBe(true);
		const last = await listHostRepositories("github.com", get, { search: "svc", page: 10 });
		expect(last.repositories.map((r) => r.fullName)).toEqual(Array.from({ length: 30 }, (_, i) => `acme/svc-${270 + i}`));
		expect(last.hasMore).toBe(false);
	});

	it("GitLab /projects, with a relative avatar made absolute on the host", async () => {
		const page = await listHostRepositories(
			"gitlab.example.com",
			async () => fixture("gitlab-projects.json"),
		);
		expect(page.repositories[0]).toEqual({
			fullName: "platform/inventory",
			url: "https://gitlab.example.com/platform/inventory.git",
			private: true,
			pushedAt: "2026-11-04T12:00:00.000Z",
			description: "Inventory service",
			ownerAvatarUrl: "https://gitlab.example.com/uploads/-/system/group/avatar/9/logo.png",
		});
		expect(page.repositories[1]).toMatchObject({ private: false, description: undefined });
	});

	it("Bitbucket /repositories/{workspace} with a workspace: the user name leaves the clone URL, a next link means more", async () => {
		const page = await listHostRepositories(
			"bitbucket.org",
			async () => fixture("bitbucket-repositories.json"),
			{ fields: { workspace: "acme-team" } },
		);
		expect(page.hasMore).toBe(true);
		expect(page.repositories).toEqual([
			{
				fullName: "acme-team/billing",
				url: "https://bitbucket.org/acme-team/billing.git",
				private: true,
				pushedAt: "2026-11-03T08:30:00.000000+00:00",
				description: "Invoices",
				ownerAvatarUrl: "https://bitbucket.org/account/acme-team/avatar/",
			},
		]);
	});

	it("Bitbucket without a workspace merges every workspace's repositories, newest update first", async () => {
		const answers: Record<string, string> = {
			"/2.0/user/workspaces": "bitbucket-user-workspaces.json",
			"/2.0/repositories/acme-team": "bitbucket-repositories.json",
			"/2.0/repositories/side-project": "bitbucket-repositories-side-project.json",
		};
		const get = vi.fn(async (url: string) => fixture(answers[new URL(url).pathname]));
		const page = await listHostRepositories("bitbucket.org", get);
		expect(page.repositories.map((r) => [r.fullName, r.pushedAt])).toEqual([
			["side-project/notes", "2026-11-06T19:45:00.000000+00:00"],
			["acme-team/billing", "2026-11-03T08:30:00.000000+00:00"],
		]);
		expect(page.hasMore).toBe(true);
	});

	it("Bitbucket has no more pages when no workspace answers with a next link", async () => {
		const get = vi.fn(async (url: string) =>
			fixture(
				url.includes("/user/workspaces")
					? "bitbucket-user-workspaces.json"
					: "bitbucket-repositories-side-project.json",
			),
		);
		const page = await listHostRepositories("bitbucket.org", get);
		expect(page.hasMore).toBe(false);
	});

	it("Bitbucket: a 403 on /user/workspaces asks for the workspace field, as an access token needs", async () => {
		const get = vi.fn(async () => {
			throw new HostAnswerError(403, "This API is not accessible by this authentication mechanism");
		});
		const error = await listHostRepositories("bitbucket.org", get).catch((e) => e);
		expect(error).toBeInstanceOf(HostFieldNeeded);
		expect(error).toMatchObject({
			field: "workspace",
			message:
				"This token can't list workspaces. An access token needs its workspace: add it, then check again.",
		});
		expect(get).toHaveBeenCalledOnce();
	});

	it("Bitbucket: a 401 on /user/workspaces stays the host's own answer", async () => {
		const get = vi.fn(async () => {
			throw new HostAnswerError(401, "Token is invalid");
		});
		const error = await listHostRepositories("bitbucket.org", get).catch((e) => e);
		expect(error).toBeInstanceOf(HostAnswerError);
		expect(error).toMatchObject({ status: 401, message: "Token is invalid" });
	});

	it("Bitbucket with a workspace never calls /user/workspaces", async () => {
		const get = vi.fn(async () => ({ values: [] }));
		await listHostRepositories("bitbucket.org", get, { fields: { workspace: "  acme-team  " } });
		expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/2.0/repositories/acme-team"]);
	});
});
