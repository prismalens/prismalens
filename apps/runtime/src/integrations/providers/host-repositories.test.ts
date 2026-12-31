// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CODE_HOSTS, memberOf } from "@prismalens/wire/config/code-hosts";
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

/** The cloud host the registry names for `member`. */
const hostOf = (member: string): string =>
	CODE_HOSTS.find((c) => memberOf(c) === member)?.facts.host ?? "";

const WS = "https://api.bitbucket.org/2.0/user/workspaces";
const REPOS = "https://api.bitbucket.org/2.0/repositories";

/** The exact requests each registry member's first page makes; a new member must add its own. */
const FIRST_PAGE: Record<string, string[]> = {
	github: [
		"https://api.github.com/user/repos?per_page=30&page=1&sort=pushed&direction=desc&affiliation=owner%2Ccollaborator%2Corganization_member",
	],
	gitlab: [
		"https://gitlab.com/api/v4/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=30&page=1",
	],
	bitbucket: [
		`${WS}?pagelen=100`,
		`${REPOS}/acme-team?sort=-updated_on&pagelen=100&role=member`,
		`${REPOS}/side-project?sort=-updated_on&pagelen=100&role=member`,
	],
};

/** An answer shaped like each member's listing, so a lister reads it without throwing. */
const emptyAnswer = (url: string): unknown =>
	url.startsWith(WS)
		? fixture("bitbucket-user-workspaces.json")
		: url.startsWith(REPOS)
			? { values: [] }
			: [];

interface Repo {
	name: string;
	updated: string;
}

/** The nth newest of a run of timestamps, so a smaller n sorts first. */
const stamp = (n: number): string =>
	new Date(Date.UTC(2026, 10, 30) - n * 60_000).toISOString();

/**
 * A Bitbucket that serves `/user/workspaces` and `/repositories/{slug}` in pages of `size`,
 * each with a `next` link, and filters by the `q` name search. `peak` is the most requests at once.
 */
function bitbucketServer(
	workspaces: Record<string, Repo[]>,
	{ size = 100, workspaceSize = 100 } = {},
) {
	const calls: string[] = [];
	const state = { inFlight: 0, peak: 0 };
	const get = async (raw: string): Promise<unknown> => {
		calls.push(raw);
		state.inFlight++;
		state.peak = Math.max(state.peak, state.inFlight);
		await new Promise((r) => setTimeout(r, 0));
		state.inFlight--;
		const url = new URL(raw);
		const page = Number(url.searchParams.get("page") ?? 1);
		const slice = <T>(rows: T[], n: number) => {
			const out = rows.slice((page - 1) * n, page * n);
			const next = new URL(raw);
			next.searchParams.set("page", String(page + 1));
			return { out, next: page * n < rows.length ? next.toString() : undefined };
		};
		if (url.pathname === "/2.0/user/workspaces") {
			const { out, next } = slice(Object.keys(workspaces), workspaceSize);
			return {
				values: out.map((slug) => ({ type: "workspace_access", workspace: { slug } })),
				next,
			};
		}
		const slug = decodeURIComponent(url.pathname.split("/").pop() ?? "");
		const needle = /^name ~ "([^"]*)"/.exec(url.searchParams.get("q") ?? "")?.[1];
		const rows = (workspaces[slug] ?? []).filter((r) => !needle || r.name.includes(needle));
		const { out, next } = slice(rows, size);
		return {
			values: out.map((r) => ({
				type: "repository",
				full_name: `${slug}/${r.name}`,
				is_private: true,
				updated_on: r.updated,
				links: { clone: [{ name: "https", href: `https://bitbucket.org/${slug}/${r.name}.git` }] },
			})),
			next,
		};
	};
	return { get, calls, state };
}

/** `count` repositories `${prefix}-0`…, the first newest, starting `from` minutes back. */
const repos = (prefix: string, count: number, from = 0): Repo[] =>
	Array.from({ length: count }, (_, i) => ({ name: `${prefix}-${from + i}`, updated: stamp(from + i) }));
const names = (page: { repositories: { fullName: string }[] }) =>
	page.repositories.map((r) => r.fullName);

describe("the URLs each host is asked for", () => {
	it("GitHub asks for the newest pushes first, and a search reads a page of 100", async () => {
		const get = vi.fn(async () => []);
		await listHostRepositories("github.com", get);
		await listHostRepositories("github.com", get, { search: "checkout" });
		expect(get.mock.calls).toEqual([
			[FIRST_PAGE.github?.[0]],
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
});

describe("what a host's list answer says about a repository", () => {
	const PUSHED = "2026-11-05T18:21:09Z";
	const said = {
		description: "Payments and carts",
		topics: ["payments", "api"],
		archived: true,
	};
	const about = async (host: string, answer: unknown, search?: string) => {
		const get = vi.fn(async () => answer);
		const page = await listHostRepositories(host, get, {
			...(host === "bitbucket.org" ? { fields: { workspace: "acme" } } : {}),
			...(search ? { search } : {}),
		});
		return { page, get };
	};
	const githubRow = (n: number, over: Record<string, unknown> = {}) => ({
		full_name: `acme/svc-${n}`,
		clone_url: `https://github.com/acme/svc-${n}.git`,
		private: true,
		pushed_at: PUSHED,
		language: "TypeScript",
		...said,
		...over,
	});
	const gitlabRow = (n: number) => ({
		path_with_namespace: `acme/svc-${n}`,
		http_url_to_repo: `https://gitlab.com/acme/svc-${n}.git`,
		visibility: "private",
		last_activity_at: PUSHED,
		...said,
	});
	const bitbucketRow = (n: number) => ({
		full_name: `acme/svc-${n}`,
		links: { clone: [{ name: "https", href: `https://bitbucket.org/acme/svc-${n}.git` }] },
		is_private: true,
		updated_on: PUSHED,
		description: said.description,
		language: "typescript",
	});
	const many = <T>(row: (n: number) => T) => Array.from({ length: 30 }, (_, i) => row(i));

	it.each([
		["GitHub", "github.com", many(githubRow), { ...said, language: "TypeScript" }],
		// GitLab's project list names no language; each would take a request of its own.
		["GitLab", "gitlab.com", many(gitlabRow), said],
		["Bitbucket", "bitbucket.org", { values: many(bitbucketRow) }, { description: said.description, language: "typescript" }],
	])("%s: hands over what it sends, in one request for a full page", async (_, host, answer, facts) => {
		const { page, get } = await about(host, answer);

		expect(get).toHaveBeenCalledOnce();
		expect(page.repositories).toHaveLength(30);
		const got = page.repositories.find((r) => r.fullName === "acme/svc-0");
		expect(got).toEqual({
			fullName: "acme/svc-0",
			url: `https://${host}/acme/svc-0.git`,
			private: true,
			pushedAt: PUSHED,
			ownerAvatarUrl: undefined,
			...facts,
		});
	});

	it("leaves out a language, topics and archived a repository does not have", async () => {
		const bare = githubRow(0, { language: null, topics: [], archived: false, description: null, pushed_at: null });
		const { page } = await about("github.com", [bare]);

		expect(page.repositories).toStrictEqual([
			{
				fullName: "acme/svc-0",
				url: "https://github.com/acme/svc-0.git",
				private: true,
				pushedAt: null,
				description: undefined,
				language: undefined,
				topics: undefined,
				archived: undefined,
				ownerAvatarUrl: undefined,
			},
		]);
	});

	it.each([
		["name", "svc-1"],
		["description", "CARTS"],
		["topic", "billing"],
	])("a GitHub search finds a repository by its %s", async (_, search) => {
		const rows = [
			githubRow(1, { description: null, topics: [] }),
			githubRow(2, { topics: [] }),
			githubRow(3, { description: null, topics: ["billing"] }),
		];
		const { page } = await about("github.com", rows, search);

		const want = { "svc-1": "acme/svc-1", CARTS: "acme/svc-2", billing: "acme/svc-3" }[search];
		expect(page.repositories.map((r) => r.fullName)).toEqual([want]);
	});
});

describe("Bitbucket listing", () => {
	const acme = { workspace: "acme-team" };

	it("with a workspace reads that workspace alone, newest first, with no role filter and no page parameter", async () => {
		const server = bitbucketServer({ "acme-team": repos("a", 3) });
		await listHostRepositories("bitbucket.org", server.get, {
			fields: acme,
			page: 2,
			search: 'bill"ing',
		});
		expect(server.calls).toEqual([
			`${REPOS}/acme-team?sort=-updated_on&pagelen=100&q=name+%7E+%22billing%22+OR+description+%7E+%22billing%22`,
		]);
	});

	it("returns page 2 as the rows after the first 30, and says whether a third page exists", async () => {
		const server = bitbucketServer({ "acme-team": repos("a", 45) });
		const first = await listHostRepositories("bitbucket.org", server.get, { fields: acme });
		const second = await listHostRepositories("bitbucket.org", server.get, { fields: acme, page: 2 });
		expect(names(first)).toEqual(repos("a", 30).map((r) => `acme-team/${r.name}`));
		expect(first.hasMore).toBe(true);
		expect(names(second)).toEqual(repos("a", 15, 30).map((r) => `acme-team/${r.name}`));
		expect(second.hasMore).toBe(false);
		expect(server.calls).toEqual([
			`${REPOS}/acme-team?sort=-updated_on&pagelen=100`,
			`${REPOS}/acme-team?sort=-updated_on&pagelen=100`,
		]);
	});

	it("without a workspace lists the workspaces, then each one as a member", async () => {
		const server = bitbucketServer({ "acme-team": [], "side-project": [] });
		await listHostRepositories("bitbucket.org", server.get);
		expect(server.calls).toEqual([
			`${WS}?pagelen=100`,
			`${REPOS}/acme-team?sort=-updated_on&pagelen=100&role=member`,
			`${REPOS}/side-project?sort=-updated_on&pagelen=100&role=member`,
		]);
	});

	it("reads every workspace past ten, five at a time, so a search reaches the eleventh", async () => {
		const all = Object.fromEntries(
			Array.from({ length: 12 }, (_, i) => [
				`ws-${i}`,
				[{ name: i === 10 ? "needle-api" : "other", updated: stamp(i) }],
			]),
		);
		const server = bitbucketServer(all);
		const page = await listHostRepositories("bitbucket.org", server.get, { search: "needle" });
		expect(names(page)).toEqual(["ws-10/needle-api"]);
		expect(server.calls).toHaveLength(13);
		expect(server.calls).toContain(
			`${REPOS}/ws-10?sort=-updated_on&pagelen=100&role=member&q=name+%7E+%22needle%22+OR+description+%7E+%22needle%22`,
		);
		expect(server.state.peak).toBe(5);
	});

	it("follows the workspaces' own next link until every workspace is read", async () => {
		const seven = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`ws-${i}`, repos(`r${i}`, 1, i)]));
		const server = bitbucketServer(seven, { workspaceSize: 3 });
		const page = await listHostRepositories("bitbucket.org", server.get);
		expect(server.calls.slice(0, 3)).toEqual([
			`${WS}?pagelen=100`,
			`${WS}?pagelen=100&page=2`,
			`${WS}?pagelen=100&page=3`,
		]);
		expect(names(page)).toEqual(Array.from({ length: 7 }, (_, i) => `ws-${i}/r${i}-${i}`));
	});

	it("asks for the workspace once a token lists more than 100 pages of workspaces", async () => {
		const get = vi.fn(async (url: string) => ({
			values: [{ type: "workspace_access", workspace: { slug: "w" } }],
			next: `${url}&more`,
		}));
		const error = await listHostRepositories("bitbucket.org", get).catch((e) => e);
		expect(error).toBeInstanceOf(HostFieldNeeded);
		expect(error).toMatchObject({
			field: "workspace",
			message:
				"This token sees too many workspaces to list them all. Add the one to pick from on Details.",
		});
		expect(get).toHaveBeenCalledTimes(100);
	});

	it("page 1 is the busiest workspace's 30 newest, and page 2 its 31st, then the older workspace's one", async () => {
		const server = bitbucketServer({ big: repos("a", 31), small: repos("b", 1, 100) });
		const first = await listHostRepositories("bitbucket.org", server.get);
		const second = await listHostRepositories("bitbucket.org", server.get, { page: 2 });
		expect(names(first)).toEqual(repos("a", 30).map((r) => `big/${r.name}`));
		expect(first.hasMore).toBe(true);
		expect(names(second)).toEqual(["big/a-30", "small/b-100"]);
		expect(second.hasMore).toBe(false);
	});

	it("never repeats or skips a repository across consecutive pages", async () => {
		const left: Record<string, number> = { a: 31, b: 25, c: 40 };
		const byWorkspace: Record<string, Repo[]> = { a: [], b: [], c: [] };
		const order: string[] = [];
		// Round-robin newest first, so every page boundary cuts across the workspaces.
		while (order.length < 96)
			for (const ws of Object.keys(left)) {
				if (!left[ws]) continue;
				const name = `${ws}-${byWorkspace[ws]?.length}`;
				byWorkspace[ws]?.push({ name, updated: stamp(order.length) });
				order.push(`${ws}/${name}`);
				left[ws]--;
			}
		const server = bitbucketServer(byWorkspace, { size: 30 });
		const pages = [];
		for (const page of [1, 2, 3, 4])
			pages.push(await listHostRepositories("bitbucket.org", server.get, { page }));
		expect(pages.map((p) => p.repositories.length)).toEqual([30, 30, 30, 6]);
		expect(pages.map((p) => p.hasMore)).toEqual([true, true, true, false]);
		expect(pages.flatMap(names)).toEqual(order);
	});

	it("orders repositories updated at the same moment by name", async () => {
		const same = stamp(0);
		const server = bitbucketServer({
			zeta: [{ name: "x", updated: same }],
			alpha: [{ name: "y", updated: same }],
		});
		expect(names(await listHostRepositories("bitbucket.org", server.get))).toEqual([
			"alpha/y",
			"zeta/x",
		]);
	});

	it("reads only as many pages of a workspace as the requested page needs", async () => {
		const server = bitbucketServer({ acme: repos("a", 250) });
		const opts = { fields: { workspace: "acme" } };
		const first = await listHostRepositories("bitbucket.org", server.get, opts);
		expect(server.calls).toEqual([`${REPOS}/acme?sort=-updated_on&pagelen=100`]);
		const fourth = await listHostRepositories("bitbucket.org", server.get, { ...opts, page: 4 });
		expect(server.calls.slice(1)).toEqual([
			`${REPOS}/acme?sort=-updated_on&pagelen=100`,
			`${REPOS}/acme?sort=-updated_on&pagelen=100&page=2`,
		]);
		expect(names(first)[29]).toBe("acme/a-29");
		expect(names(fourth)).toEqual(repos("a", 30, 90).map((r) => `acme/${r.name}`));
		expect(fourth.hasMore).toBe(true);
		const last = await listHostRepositories("bitbucket.org", server.get, { ...opts, page: 9 });
		expect(names(last)).toEqual(repos("a", 10, 240).map((r) => `acme/${r.name}`));
		expect(last.hasMore).toBe(false);
	});

	it("says there is more when a workspace still has a next page, though 30 rows fill the page exactly", async () => {
		const server = bitbucketServer({ acme: repos("a", 75) }, { size: 30 });
		const opts = { fields: { workspace: "acme" } };
		const second = await listHostRepositories("bitbucket.org", server.get, { ...opts, page: 2 });
		expect(names(second)).toEqual(repos("a", 30, 30).map((r) => `acme/${r.name}`));
		expect(second.hasMore).toBe(true);
		const third = await listHostRepositories("bitbucket.org", server.get, { ...opts, page: 3 });
		expect(names(third)).toEqual(repos("a", 15, 60).map((r) => `acme/${r.name}`));
		expect(third.hasMore).toBe(false);
	});
});

describe("verifyHostToken is the same listing Add project shows", () => {
	it.each(CODE_HOSTS.map((c) => memberOf(c)))(
		"%s: discovery and verification each request exactly its first-page list",
		async (member) => {
			const host = hostOf(member);
			const discovered = vi.fn(async (url: string) => emptyAnswer(url));
			const verified = vi.fn(async (url: string) => emptyAnswer(url));
			await listHostRepositories(host, discovered, { page: 1 });
			await verifyHostToken(host, verified);
			expect(discovered.mock.calls.map(([url]) => url)).toEqual(FIRST_PAGE[member]);
			expect(verified.mock.calls.map(([url]) => url)).toEqual(FIRST_PAGE[member]);
		},
	);

	it("Bitbucket: verifying with a workspace requests the same single workspace as discovery", async () => {
		const fields = { workspace: "acme-team" };
		const discovered = vi.fn(async () => ({ values: [] }));
		const verified = vi.fn(async () => ({ values: [] }));
		await listHostRepositories("bitbucket.org", discovered, { page: 1, fields });
		await verifyHostToken("bitbucket.org", verified, fields);
		expect(verified.mock.calls).toEqual([
			[`${REPOS}/acme-team?sort=-updated_on&pagelen=100`],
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

	it("Bitbucket /repositories/{workspace} with a workspace: the user name leaves the clone URL, and its next link is followed", async () => {
		const get = vi.fn(async (url: string) =>
			url.endsWith("&page=2") ? { values: [] } : fixture("bitbucket-repositories.json"),
		);
		const page = await listHostRepositories("bitbucket.org", get, {
			fields: { workspace: "acme-team" },
		});
		expect(get.mock.calls.map(([url]) => url)).toEqual([
			`${REPOS}/acme-team?sort=-updated_on&pagelen=100`,
			"https://api.bitbucket.org/2.0/repositories/acme-team?sort=-updated_on&pagelen=100&page=2",
		]);
		expect(page.hasMore).toBe(false);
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
		const get = vi.fn(async (url: string) =>
			url.endsWith("&page=2") ? { values: [] } : fixture(answers[new URL(url).pathname] ?? ""),
		);
		const page = await listHostRepositories("bitbucket.org", get);
		expect(page.repositories.map((r) => [r.fullName, r.pushedAt])).toEqual([
			["side-project/notes", "2026-11-06T19:45:00.000000+00:00"],
			["acme-team/billing", "2026-11-03T08:30:00.000000+00:00"],
		]);
		expect(page.hasMore).toBe(false);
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
				"This token can't list workspaces. Add its workspace on Details, then test again.",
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
