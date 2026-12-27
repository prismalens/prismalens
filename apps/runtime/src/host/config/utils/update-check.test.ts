// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHome } from "./home-marker.js";
import { pathToFileURL } from "node:url";
import {
	fetchLatestVersion,
	lookupLatestVersion,
	refreshAgentReleases,
	isExactVersion,
	readCache,
	refreshUpdateCache,
	releaseReadiness,
	releaseReady,
} from "./update-check.js";

function makeTmpDir(): string {
	const dir = join(
		tmpdir(),
		`prismalens-update-check-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(dir, { recursive: true });
	openHome(dir);
	mkdirSync(join(dir, "config"), { recursive: true });
	mkdirSync(join(dir, "cache/update"), { recursive: true });
	return dir;
}

describe("fetchLatestVersion", () => {
	const releases = (list: unknown) =>
		(async (url: string | URL | Request) => {
			requested.push(String(url));
			return { ok: true, json: async () => list } as unknown as Response;
		}) as unknown as typeof fetch;
	const requested: string[] = [];

	it("skips a malformed release entry and says why when no entry is usable, instead of rejecting", async () => {
		const valid = { tag_name: "v0.5.6-nightly.20261117.12", draft: false, assets: [{ name: "SHA256SUMS" }] };
		expect(await lookupLatestVersion(releases([null, { tag_name: "v0.5.7", draft: false, assets: {} }, valid]), "nightly")).toEqual({
			version: "0.5.6-nightly.20261117.12",
		});
		expect(await lookupLatestVersion(releases([null, 7, { tag_name: "v0.5.7", draft: false, assets: {} }]), "nightly")).toEqual({
			version: null,
			reason: "none of GitHub's newest 3 releases is a release with its downloads attached",
		});
	});

	it("reads nightlies from GitHub's releases, not npm (#717)", async () => {
		const version = await fetchLatestVersion(
			releases([{ tag_name: "v0.5.5", draft: false, assets: [{ name: "SHA256SUMS" }] }, { tag_name: "v0.5.6-nightly.20261117.12", draft: false, assets: [{ name: "SHA256SUMS" }] }, { tag_name: "v0.5.6-nightly.20261118.13", draft: true, assets: [{ name: "SHA256SUMS" }] }, { tag_name: "v0.5.6-nightly.20261119.14", draft: false, assets: [] }, { tag_name: "v0.5.0-rc.3", draft: false, assets: [{ name: "SHA256SUMS" }] }]),
			"nightly",
		);
		expect(version).toBe("0.5.6-nightly.20261117.12");
		expect(requested.at(-1)).toBe("https://api.github.com/repos/prismalens/prismalens/releases?per_page=10");
	});

	it("pages past ten newer non-nightly releases to the newest ready nightly, and gives up after five pages", async () => {
		const ready = (tag: string) => ({ tag_name: tag, draft: false, assets: [{ name: "SHA256SUMS" }] });
		const stables = (page: number, count = 10) => Array.from({ length: count }, (_, i) => ready(`v1.${page}.${count - i}`));
		const pagedFetch = (pages: unknown[][]) =>
			(async (url: string | URL | Request) => {
				const page = Number(/&page=(\d+)/.exec(String(url))?.[1] ?? 1);
				return { ok: true, json: async () => pages[page - 1] ?? [] } as unknown as Response;
			}) as unknown as typeof fetch;
		const nightly = ready("v0.5.6-nightly.20261117.12");

		expect(await lookupLatestVersion(pagedFetch([stables(1), [...stables(2, 9), nightly]]), "nightly", true)).toEqual({ version: "0.5.6-nightly.20261117.12" });
		expect(await lookupLatestVersion(pagedFetch([1, 2, 3, 4].map((p) => stables(p)).concat([[...stables(5, 9), nightly]])), "nightly", true)).toEqual({ version: "0.5.6-nightly.20261117.12" });
		expect(await lookupLatestVersion(pagedFetch([1, 2, 3, 4, 5].map((p) => stables(p)).concat([[nightly]])), "nightly", true)).toEqual({
			version: null,
			reason: "none of GitHub's newest 50 releases is a nightly release with its downloads attached",
		});
	});

	it("reports the number of releases it read when the list runs out", async () => {
		const ready = (tag: string) => ({ tag_name: tag, draft: false, assets: [{ name: "SHA256SUMS" }] });
		const pages = [Array.from({ length: 10 }, (_, i) => ready(`v1.0.${i}`)), [ready("v1.1.0")]];
		const pagedFetch = (async (url: string | URL | Request) => {
			const page = Number(/&page=(\d+)/.exec(String(url))?.[1] ?? 1);
			return { ok: true, json: async () => pages[page - 1] ?? [] } as unknown as Response;
		}) as unknown as typeof fetch;
		expect(await lookupLatestVersion(pagedFetch, "nightly", true)).toEqual({
			version: null,
			reason: "none of GitHub's newest 11 releases is a nightly release with its downloads attached",
		});
	});

	it("gives a background nightly check 3 s per page, not the manual 20 s", async () => {
		const silent = ((_url: string | URL | Request, init?: RequestInit) =>
			new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof fetch;
		expect(await lookupLatestVersion(silent, "nightly", true, "background")).toEqual({
			version: null,
			reason: "GitHub didn't answer within 3 s",
		});
		// Waits out the real 3 s deadline.
	}, 10_000);

	it("picks a stable release once it overtakes the newest nightly", async () => {
		expect(await fetchLatestVersion(releases([{ tag_name: "v0.5.6", draft: false, assets: [{ name: "SHA256SUMS" }] }, { tag_name: "v0.5.6-nightly.20261117.12", draft: false, assets: [{ name: "SHA256SUMS" }] }]), "nightly")).toBe("0.5.6");
	});

	it("returns null when the releases call fails or throws", async () => {
		const failing = (async () => ({ ok: false, status: 403 }) as unknown as Response) as unknown as typeof fetch;
		expect(await fetchLatestVersion(failing, "nightly")).toBe(null);
		const throwing = (async () => {
			throw new Error("network down");
		}) as unknown as typeof fetch;
		expect(await fetchLatestVersion(throwing, "nightly")).toBe(null);
		expect(await fetchLatestVersion(releases([{ tag_name: "garbage", draft: false, assets: [{ name: "SHA256SUMS" }] }]), "nightly")).toBe(null);
	});

	it("returns null for stable when Location is a prerelease like v0.6.0-rc.1", async () => {
		const fakeFetch = (async () => {
			return {
				headers: {
					get: (name: string) =>
						name.toLowerCase() === "location"
							? "https://github.com/prismalens/prismalens/releases/tag/v0.6.0-rc.1"
							: null,
				},
			} as unknown as Response;
		}) as unknown as typeof fetch;

		const version = await fetchLatestVersion(fakeFetch, "stable");
		expect(version).toBe(null);
	});

	it("returns version for stable when Location is a plain release like v0.6.0", async () => {
		const fakeFetch = (async () => {
			return {
				headers: {
					get: (name: string) =>
						name.toLowerCase() === "location"
							? "https://github.com/prismalens/prismalens/releases/tag/v0.6.0"
							: null,
				},
			} as unknown as Response;
		}) as unknown as typeof fetch;

		const version = await fetchLatestVersion(fakeFetch, "stable");
		expect(version).toBe("0.6.0");
	});
});

describe("readCache channel isolation", () => {
	it("isolates nightly cache from stable reads and handles unversioned caches", () => {
		const dir = makeTmpDir();
		try {
			writeFileSync(
				join(dir, "cache/update/check.json"),
				JSON.stringify({
					checkedAt: 1,
					latest: "0.5.4-nightly.20261111.7",
					channel: "nightly",
				}),
				"utf8",
			);

			expect(readCache(dir)).toBe(null);
			expect(readCache(dir, "nightly")).toEqual({
				checkedAt: 1,
				latest: "0.5.4-nightly.20261111.7",
				channel: "nightly",
			});

			writeFileSync(
				join(dir, "cache/update/check.json"),
				JSON.stringify({
					checkedAt: 2,
					latest: "0.5.3",
				}),
				"utf8",
			);

			expect(readCache(dir)).toEqual({
				checkedAt: 2,
				latest: "0.5.3",
			});
			expect(readCache(dir, "nightly")).toBe(null);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("refreshUpdateCache", () => {
	it("writes nightly cache and never requests SHA256SUMS", async () => {
		const dir = makeTmpDir();
		try {
			const requestedUrls: string[] = [];
			const fakeFetch = (async (url: string | URL | Request) => {
				requestedUrls.push(String(url));
				return {
					ok: true,
					json: async () => [
						{ tag_name: "v0.5.3", draft: false, assets: [{ name: "SHA256SUMS" }] },
						{ tag_name: "v0.5.4-nightly.20261111.7", draft: false, assets: [{ name: "SHA256SUMS" }] },
					],
				} as unknown as Response;
			}) as unknown as typeof fetch;

			await refreshUpdateCache(dir, fakeFetch, 1000, "nightly");

			const raw = readFileSync(join(dir, "cache/update/check.json"), "utf8");
			expect(raw).toBe(
				'{"checkedAt":1000,"latest":"0.5.4-nightly.20261111.7","channel":"nightly"}\n',
			);

			expect(requestedUrls).toEqual([
				"https://api.github.com/repos/prismalens/prismalens/releases?per_page=10",
			]);
			expect(requestedUrls.some((u) => u.includes("SHA256SUMS"))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("isExactVersion", () => {
	it("validates exact semver representations correctly", () => {
		expect(isExactVersion("0.5.4-nightly.20261111.7")).toBe(true);
		expect(isExactVersion("v0.5.4")).toBe(false);
		expect(isExactVersion("0.5.4-nightly.01")).toBe(false);
		expect(isExactVersion("0.5")).toBe(false);
	});
});

describe("releaseReady (#717)", () => {
	it("asks the mirror npm's launcher downloads from, file: or https:, with its credentials as a header", async () => {
		const dir = makeTmpDir();
		try {
			mkdirSync(join(dir, "v0.5.7-nightly.20261117.1"));
			writeFileSync(join(dir, "v0.5.7-nightly.20261117.1", "SHA256SUMS"), "");
			const env = { PRISMALENS_RELEASE_BASE_URL: pathToFileURL(dir).href };
			expect(await releaseReady("0.5.7-nightly.20261117.1", fetch, env)).toBe(true);
			expect(await releaseReady("0.5.8", fetch, env)).toBe(false);
			const seen: { url: string; auth?: string }[] = [];
			const fakeFetch = (async (url: string, init: RequestInit) => {
				seen.push({ url: String(url), auth: (init.headers as Record<string, string>).authorization });
				return new Response(null, { status: 200 });
			}) as unknown as typeof fetch;
			expect(
				await releaseReady("0.5.7", fakeFetch, { PRISMALENS_RELEASE_BASE_URL: "https://bot:tok@mirror.corp/gh/" }),
			).toBe(true);
			expect(seen).toEqual([
				{ url: "https://mirror.corp/gh/v0.5.7/SHA256SUMS", auth: `Basic ${Buffer.from("bot:tok").toString("base64")}` },
			]);
			expect(await releaseReady("0.5.7", fakeFetch, { PRISMALENS_RELEASE_BASE_URL: "http://mirror.corp" })).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("refreshAgentReleases (#1180)", () => {
	const DAY = 24 * 60 * 60 * 1000;
	const npm = (version: string) => {
		const urls: string[] = [];
		const fetchImpl = (async (url: string | URL | Request) => {
			urls.push(String(url));
			return new Response(JSON.stringify({ version }), { status: 200 });
		}) as typeof fetch;
		return { urls, fetchImpl };
	};

	it("fetches nothing while Check for updates is off", async () => {
		const { urls, fetchImpl } = npm("0.200.0");
		const cache = { "@openai/codex": { checkedAt: 0, latest: "0.171.0" } };
		const next = await refreshAgentReleases(["@openai/codex"], cache, {
			enabled: false,
			now: 10 * DAY,
			fetchImpl,
		});
		expect(urls).toEqual([]);
		expect(next).toBe(cache);
	});

	it("reads each package's latest from the npm registry once a day", async () => {
		const { urls, fetchImpl } = npm("0.200.0");
		const next = await refreshAgentReleases(
			["@openai/codex", "@anthropic-ai/claude-code", "@openai/codex"],
			{ "@anthropic-ai/claude-code": { checkedAt: DAY, latest: "0.70.0" } },
			{ enabled: true, now: DAY + DAY - 1, fetchImpl },
		);
		expect(urls).toEqual(["https://registry.npmjs.org/@openai/codex/latest"]);
		expect(next).toEqual({
			"@openai/codex": { checkedAt: 2 * DAY - 1, latest: "0.200.0" },
			"@anthropic-ai/claude-code": { checkedAt: DAY, latest: "0.70.0" },
		});
	});

	it("reads a package again once its entry is a day old", async () => {
		const { urls, fetchImpl } = npm("0.200.0");
		const next = await refreshAgentReleases(
			["@anthropic-ai/claude-code"],
			{ "@anthropic-ai/claude-code": { checkedAt: DAY, latest: "0.70.0" } },
			{ enabled: true, now: 2 * DAY, fetchImpl },
		);
		expect(urls).toEqual([
			"https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
		]);
		expect(next).toEqual({
			"@anthropic-ai/claude-code": { checkedAt: 2 * DAY, latest: "0.200.0" },
		});
	});

	it.each([
		["refused", 403, '{"version":"1.2.3"}'],
		["malformed", 200, "{}"],
	])("a %s answer records null", async (_, status, body) => {
		const fetchImpl = (async () =>
			new Response(body, { status })) as unknown as typeof fetch;
		const next = await refreshAgentReleases(["opencode-ai"], {}, {
			enabled: true,
			now: 5,
			fetchImpl,
		});
		expect(next).toEqual({ "opencode-ai": { checkedAt: 5, latest: null } });
	});
});

describe("a slow GitHub answer (4 s)", () => {
	let server: Server;
	let local: string;

	beforeAll(async () => {
		server = createServer((req, res) => {
			setTimeout(() => {
				if (req.url?.endsWith("/releases/latest"))
					res.writeHead(302, { location: "/releases/tag/v1.2.3" });
				else res.writeHead(200);
				res.end();
			}, 4_000);
		});
		await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
		local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(async () => {
		server.closeAllConnections();
		await new Promise((ok) => server.close(ok));
	});

	// Only the host changes; method, redirect and signal reach the real fetch.
	const toLocal: typeof fetch = (url, init) =>
		fetch(`${local}${new URL(String(url)).pathname}`, init);

	it("manual lookup and readiness wait out the answer; background ones give up after 3 s", async () => {
		const [manual, ready, background, notReady] = await Promise.all([
			lookupLatestVersion(toLocal, "stable", false, "manual"),
			releaseReadiness("1.2.3", toLocal, {}, "manual"),
			lookupLatestVersion(toLocal, "stable", false, "background"),
			releaseReadiness("1.2.3", toLocal, {}, "background"),
		]);
		expect(manual).toEqual({ version: "1.2.3" });
		expect(ready).toBe("ready");
		expect(background).toEqual({
			version: null,
			reason: "GitHub didn't answer within 3 s",
		});
		expect(notReady).toBe("failed");
	}, 30_000);

	it("caches a background timeout as failed and a manual answer as the latest", async () => {
		const dir = makeTmpDir();
		try {
			expect(await refreshUpdateCache(dir, toLocal, 1_000, "stable", false, "background")).toEqual({
				checkedAt: 1_000,
				latest: null,
				check: "failed",
				channel: "stable",
			});
			expect(await refreshUpdateCache(dir, toLocal, 2_000, "stable", false, "manual")).toEqual({
				checkedAt: 2_000,
				latest: "1.2.3",
				channel: "stable",
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30_000);

	it("names the 20 s budget in a manual timeout reason", async () => {
		const timesOut: typeof fetch = async () => {
			throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
		};
		expect(await lookupLatestVersion(timesOut, "stable", false, "manual")).toEqual({
			version: null,
			reason: "GitHub didn't answer within 20 s",
		});
	});
});
