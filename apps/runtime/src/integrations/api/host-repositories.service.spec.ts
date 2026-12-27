// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { GitCredential } from "../../agents/harness/git-credential.js";
import {
	GitCredentialAmbiguousError,
	type GitCredentialService,
} from "./git-credential.service.js";
import {
	HostListingError,
	HostRepositoriesService,
} from "./host-repositories.service.js";

const stored = (host: string) =>
	new GitCredential({ source: "connection", label: "work", via: "header" } as never, "tok-123", { host });
const machine = () => new GitCredential({ source: "machine", label: "helper", via: "helper" } as never);

function service(cred: () => GitCredential | Promise<GitCredential>, body: unknown = []) {
	const credentials = {
		remoteCredential: vi.fn(async () => cred()),
		candidates: vi.fn(async () => [{ connectionId: "c1" }]),
	} as unknown as GitCredentialService;
	const s = new HostRepositoriesService(credentials);
	const fetchImpl = vi.fn(async () => new Response(JSON.stringify(body)));
	s.fetchImpl = fetchImpl as never;
	return { s, fetchImpl, credentials };
}

describe("HostRepositoriesService", () => {
	it("lists with the stored token, sent only to the host's API", async () => {
		const { s, fetchImpl } = service(() => stored("github.com"), [
			{ full_name: "acme/app", clone_url: "https://github.com/acme/app.git", private: true, pushed_at: "2026-11-01T00:00:00Z" },
		]);
		const page = await s.list({ host: "github.com" });
		expect(page).toMatchObject({ credential: "resolved", repositories: [{ fullName: "acme/app", private: true }] });
		const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toMatch(/^https:\/\/api\.github\.com\/user\/repos\?/);
		expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok-123");
	});

	it("says there is no credential when only the machine's git or nothing would clone", async () => {
		const { s, fetchImpl } = service(machine);
		expect(await s.list({ host: "gitlab.example.com" })).toEqual({ credential: "none", repositories: [], hasMore: false });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("uses the first of two saved tokens rather than failing", async () => {
		let calls = 0;
		const { s, credentials } = service(() => {
			if (calls++ === 0) throw new GitCredentialAmbiguousError("bitbucket.org", []);
			return stored("bitbucket.org");
		}, { values: [] });
		expect((await s.list({ host: "bitbucket.org" })).credential).toBe("resolved");
		expect(credentials.remoteCredential).toHaveBeenLastCalledWith(expect.objectContaining({ pick: "c1" }));
	});

	it("lists with the first saved workspace token when twg passed the account check and token selection is ambiguous", async () => {
		const cli = new GitCredential(
			{ source: "machine", label: "twg", via: "twg" },
			undefined,
			{ host: "bitbucket.org", twg: async () => null },
		);
		const { s, credentials, fetchImpl } = service(() => cli, { values: [] });
		const resolve = vi
			.fn()
			.mockRejectedValueOnce(new GitCredentialAmbiguousError("bitbucket.org", []))
			.mockResolvedValueOnce(stored("bitbucket.org"));
		Object.assign(credentials, { resolveForUse: resolve });
		expect((await s.list({ host: "bitbucket.org" })).credential).toBe("resolved");
		expect(resolve.mock.calls.map(([ref]) => ref.pick)).toEqual([null, "c1"]);
		expect(
			new Headers(
				(fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers,
			).get("authorization"),
		).toBe("Bearer tok-123");
	});

	it("passes a host's refusal on, and refuses a non-host", async () => {
		const { s, fetchImpl } = service(() => stored("gitlab.example.com"));
		fetchImpl.mockResolvedValueOnce(new Response("", { status: 403 }));
		await expect(s.list({ host: "gitlab.example.com" })).rejects.toBeInstanceOf(HostListingError);
		await expect(s.list({ host: "not a host/../x" })).rejects.toBeInstanceOf(HostListingError);
	});

	it("lists a saved Bitbucket token's workspace only, with no role filter", async () => {
		const cred = new GitCredential(
			{ source: "connection", label: "work", via: "header", connectionId: "c1" } as never,
			"bb-tok",
			{ host: "bitbucket.org" },
		);
		const { s, fetchImpl, credentials } = service(() => cred, { values: [] });
		(credentials as unknown as { tokenFor: unknown }).tokenFor = vi.fn(async () => ({
			fields: { workspace: "acme-team" },
		}));
		await s.list({ host: "bitbucket.org", page: 2 });
		expect(credentials.tokenFor).toHaveBeenCalledWith("https://bitbucket.org/", "c1");
		const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://api.bitbucket.org/2.0/repositories/acme-team?sort=-updated_on&pagelen=100");
		expect(new Headers(init.headers).get("authorization")).toBe("Bearer bb-tok");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	describe("check", () => {
		const github = [
			{ full_name: "acme/app", clone_url: "https://github.com/acme/app.git", private: true, pushed_at: "2026-11-01T00:00:00Z" },
		];
		const fields = {};

		it("signs the draft token and returns the first page of repositories", async () => {
			const { s, fetchImpl, credentials } = service(machine, github);
			const result = await s.check("github.com", "ghp_draft", fields);
			expect(result).toEqual({
				ok: true,
				page: {
					repositories: [
						{
							fullName: "acme/app",
							url: "https://github.com/acme/app.git",
							private: true,
							pushedAt: "2026-11-01T00:00:00Z",
							description: undefined,
							ownerAvatarUrl: undefined,
						},
					],
					hasMore: false,
				},
			});
			const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
			expect(url).toMatch(/^https:\/\/api\.github\.com\/user\/repos\?per_page=30&page=1&/);
			expect(new Headers(init.headers).get("authorization")).toBe("Bearer ghp_draft");
			expect(credentials.remoteCredential).not.toHaveBeenCalled();
		});

		it("passes the draft's workspace to a Bitbucket listing", async () => {
			const { s, fetchImpl } = service(machine, { values: [] });
			expect(await s.check("bitbucket.org", "bb", { workspace: "acme-team" })).toEqual({
				ok: true,
				page: { repositories: [], hasMore: false },
			});
			expect((fetchImpl.mock.calls as unknown as [string][]).map(([u]) => u)).toEqual([
				"https://api.bitbucket.org/2.0/repositories/acme-team?sort=-updated_on&pagelen=100",
			]);
		});

		it("reports a 401 as the host refusing the token", async () => {
			const { s, fetchImpl } = service(machine);
			fetchImpl.mockResolvedValueOnce(new Response("", { status: 401 }));
			expect(await s.check("gitlab.example.com", "glpat", fields)).toEqual({
				ok: false,
				refused: true,
				message: "gitlab.example.com refused the token (401). Check that it was pasted whole and has not expired or been revoked.",
			});
		});

		it("reports a 403 as a missing scope, not a refusal", async () => {
			const { s, fetchImpl } = service(machine);
			fetchImpl.mockResolvedValueOnce(new Response("", { status: 403 }));
			expect(await s.check("gitlab.example.com", "glpat", fields)).toEqual({
				ok: false,
				refused: false,
				message: "gitlab.example.com answered 403 when listing repositories; the token may lack the scope to list them.",
			});
		});

		it("reports another status without the scope hint", async () => {
			const { s, fetchImpl } = service(machine);
			fetchImpl.mockResolvedValueOnce(new Response("", { status: 500 }));
			expect(await s.check("gitlab.example.com", "glpat", fields)).toEqual({
				ok: false,
				refused: false,
				message: "gitlab.example.com answered 500 when listing repositories.",
			});
		});

		it("asks for the workspace when a Bitbucket token cannot list workspaces", async () => {
			const { s, fetchImpl } = service(machine);
			fetchImpl.mockResolvedValueOnce(new Response("", { status: 403 }));
			expect(await s.check("bitbucket.org", "access-token", fields)).toEqual({
				ok: false,
				refused: false,
				message: "This token can't list workspaces. Add its workspace on Details, then test again.",
			});
		});

		it("names the host it could not reach", async () => {
			const { s, fetchImpl } = service(machine);
			fetchImpl.mockRejectedValueOnce(new Error("getaddrinfo ENOTFOUND"));
			expect(await s.check("gitlab.example.com", "glpat", fields)).toEqual({
				ok: false,
				refused: false,
				message: "Could not reach gitlab.example.com: getaddrinfo ENOTFOUND",
			});
		});
	});
});
