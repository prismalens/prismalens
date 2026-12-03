// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	availableUpdate,
	candidates,
	isNewer,
	nativeAsset,
	sumFor,
	updateCheckEnabled,
} from "./updates.js";

const RELEASES = "https://github.com/prismalens/prismalens/releases";
const API =
	"https://api.github.com/repos/prismalens/prismalens/releases?per_page=30";
const FILE = (v: string, name: string) => `${RELEASES}/download/v${v}/${name}`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const CURRENT = "0.9.1-nightly.20990101.9";
const OLDER_NEXT = "0.9.1-nightly.20990101.10";
const NEXT = "0.9.1-nightly.20990102.11";

const EXE = (v: string) => `PrismaLens-Setup-${v}-win-x64-unsigned.exe`;
const DMG = (v: string) => `PrismaLens-${v}-mac-arm64-unsigned.dmg`;
const DEB = (v: string) => `prismalens-app_${v}_amd64-unsigned.deb`;

/** release-artifacts.json as a release ships it (v0.5.8's shape). */
function manifest(v: string) {
	const row = (
		name: string,
		os: string,
		arch: string,
		kind: string,
		format?: string,
	) => ({
		name,
		os,
		arch,
		kind,
		...(format && { format }),
		signed: false,
		primary: kind === "installer",
		size: 1,
	});
	return {
		schema: 1,
		version: v,
		channel: "release",
		artifacts: [
			row(`prismalens-${v}-win32-x64.zip`, "win32", "x64", "cli-archive"),
			row("PrismaLens-Windows-X64-unsigned.zip", "win32", "x64", "app-zip"),
			row("PrismaLens-macOS-ARM64-unsigned.zip", "darwin", "arm64", "app-zip"),
			row(EXE(v), "win32", "x64", "installer", "exe"),
			row(DMG(v), "darwin", "arm64", "installer", "dmg"),
			row(DEB(v), "linux", "x64", "installer", "deb"),
		],
	};
}

type Table = Record<string, [number, string?]>;
type Broken = "sums" | "manifest" | "digest" | "row" | "asset-digest" | "head";

/** One release's files, broken in one way when asked. */
function files(v: string, broken?: Broken): Table {
	const m = manifest(v);
	if (broken === "row")
		m.artifacts = m.artifacts.filter((a) => a.name !== EXE(v));
	const body = JSON.stringify(m);
	const listed = [EXE(v), DMG(v), DEB(v)].filter(
		(name) => !(broken === "asset-digest" && name === EXE(v)),
	);
	const sums = [
		`${broken === "digest" ? "0".repeat(64) : sha(body)}  release-artifacts.json`,
		...listed.map((name) => `${sha(name)}  ${name}`),
	].join("\n");
	const table: Table = {};
	if (broken !== "sums") table[FILE(v, "SHA256SUMS")] = [200, `${sums}\n`];
	if (broken !== "manifest")
		table[FILE(v, "release-artifacts.json")] = [200, body];
	// GitHub answers an asset with a redirect to its storage.
	for (const name of [EXE(v), DMG(v), DEB(v)])
		table[FILE(v, name)] = [broken === "head" && name === EXE(v) ? 404 : 302];
	return table;
}

const releases = (...versions: string[]): Table => ({
	[API]: [
		200,
		JSON.stringify(versions.map((v) => ({ tag_name: `v${v}`, draft: false }))),
	],
});

/** A GitHub that serves `table` and records every request as `METHOD url`. */
function github(table: Table) {
	const seen: string[] = [];
	const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
		seen.push(`${init?.method ?? "GET"} ${String(url)}`);
		const [status, body] = table[String(url)] ?? [404];
		return new Response(status === 200 ? body : null, { status });
	}) as typeof fetch;
	return { fetchImpl, seen };
}

const nsis = {
	current: CURRENT,
	channel: "nightly",
	owner: "native-nsis",
	platform: "win32",
	arch: "x64",
} as const;

describe("candidates (#1239)", () => {
	const list = [
		{ tag_name: "v0.9.1-nightly.20990101.9", draft: false },
		{ tag_name: "v0.9.1-nightly.20990101.10", draft: false },
		{ tag_name: "v0.9.0", draft: false },
		{ tag_name: "v0.9.1", draft: false },
		{ tag_name: "v0.9.2", draft: true },
		{ tag_name: "v0.9.3-rc.1", draft: false },
		{ tag_name: "garbage", draft: false },
		{ tag_name: "v0.9.2-nightly.20990103.1", draft: false },
	];
	it("offers a nightly reader the newer nightlies and stables, newest first, no draft or other tag", () => {
		expect(candidates(list, "0.9.1-nightly.20990101.9", "nightly")).toEqual([
			"0.9.2-nightly.20990103.1",
			"0.9.1",
			"0.9.1-nightly.20990101.10",
		]);
	});
	it("offers a stable reader newer stables only", () => {
		expect(candidates(list, "0.8.0", "stable")).toEqual(["0.9.1", "0.9.0"]);
	});
	it("offers nothing older than the current version", () => {
		expect(candidates(list, "0.9.2", "stable")).toEqual([]);
	});
	it("is empty for an answer that isn't a list", () => {
		expect(candidates({ message: "rate limited" }, "0.8.0", "stable")).toEqual(
			[],
		);
	});
});

describe("sumFor (#1239)", () => {
	const a = "a".repeat(64);
	const b = "b".repeat(64);
	const sums = `${a}  release-artifacts.json\r\n${b} *PrismaLens.dmg\n`;
	it("reads the digest of the exact name, in text and binary form", () => {
		expect(sumFor(sums, "release-artifacts.json")).toBe(a);
		expect(sumFor(sums, "PrismaLens.dmg")).toBe(b);
	});
	it("is null for a name that is only part of a listed one", () => {
		expect(sumFor(sums, "artifacts.json")).toBe(null);
		expect(sumFor(sums, "PrismaLens")).toBe(null);
	});
});

describe("nativeAsset (#1239)", () => {
	const m = manifest("0.9.0");
	it.each([
		["native-nsis", "win32", "x64", EXE("0.9.0")],
		["native-dmg", "darwin", "arm64", DMG("0.9.0")],
		["native-deb", "linux", "x64", DEB("0.9.0")],
	] as const)("%s on %s %s takes %s", (owner, platform, arch, name) => {
		expect(nativeAsset(m, owner, platform, arch)).toBe(name);
	});
	it("is null on an arch the release has no installer for", () => {
		expect(nativeAsset(m, "native-dmg", "darwin", "x64")).toBe(null);
	});
	it.each(["installer", "homebrew", "scoop", "unknown"] as const)(
		"is null for %s, which is no native owner",
		(owner) => {
			expect(nativeAsset(m, owner, "darwin", "arm64")).toBe(null);
		},
	);
});

describe("availableUpdate (#1239)", () => {
	it.each([
		["native-nsis", "win32", "x64", EXE(NEXT)],
		["native-dmg", "darwin", "arm64", DMG(NEXT)],
		["native-deb", "linux", "x64", DEB(NEXT)],
	] as const)(
		"offers a nightly %s on %s %s the newer nightly, linking %s",
		async (owner, platform, arch, name) => {
			const { fetchImpl, seen } = github({
				...releases(CURRENT, NEXT),
				...files(NEXT),
			});
			const found = await availableUpdate(
				{ current: CURRENT, channel: "nightly", owner, platform, arch },
				fetchImpl,
			);
			const url = `https://github.com/prismalens/prismalens/releases/download/v${NEXT}/${name}`;
			expect(found).toEqual({ version: NEXT, channel: "nightly", url });
			expect(seen).toContain(`HEAD ${url}`);
		},
	);

	it.each([
		["has no SHA256SUMS", "sums"],
		["has no manifest", "manifest"],
		["has a manifest SHA256SUMS doesn't match", "digest"],
		["has no installer row for this OS", "row"],
		["lists no digest for this OS's installer", "asset-digest"],
		["answers 404 for this OS's installer", "head"],
	] as const)(
		"skips a newer release that %s (%s), for the next one",
		async (_what, broken) => {
			const { fetchImpl } = github({
				...releases(OLDER_NEXT, NEXT),
				...files(NEXT, broken),
				...files(OLDER_NEXT),
			});
			expect(await availableUpdate(nsis, fetchImpl)).toEqual({
				version: OLDER_NEXT,
				channel: "nightly",
				url: FILE(OLDER_NEXT, EXE(OLDER_NEXT)),
			});
		},
	);

	it("offers nothing when the only newer release lacks this OS's installer", async () => {
		const { fetchImpl } = github({ ...releases(NEXT), ...files(NEXT, "row") });
		expect(await availableUpdate(nsis, fetchImpl)).toBe(null);
	});

	it("never offers a stable reader a nightly", async () => {
		const { fetchImpl } = github({
			...releases(NEXT, "0.9.0"),
			...files(NEXT),
			...files("0.9.0"),
		});
		expect(
			await availableUpdate(
				{ ...nsis, current: "0.8.0", channel: "stable" },
				fetchImpl,
			),
		).toEqual({
			version: "0.9.0",
			channel: "stable",
			url: FILE("0.9.0", EXE("0.9.0")),
		});
	});

	it("offers a nightly set to stable no older stable", async () => {
		const { fetchImpl } = github({ ...releases("0.9.0"), ...files("0.9.0") });
		expect(
			await availableUpdate({ ...nsis, channel: "stable" }, fetchImpl),
		).toBe(null);
	});

	it.each(["installer", "homebrew", "scoop", "unknown"] as const)(
		"links the release page for %s",
		async (owner) => {
			const { fetchImpl } = github({ ...releases("0.9.0"), ...files("0.9.0") });
			expect(
				await availableUpdate(
					{ current: "0.8.0", channel: "stable", owner },
					fetchImpl,
				),
			).toEqual({
				version: "0.9.0",
				channel: "stable",
				url: `${RELEASES}/tag/v0.9.0`,
			});
		},
	);

	it("waits while a release's downloads are still being built", async () => {
		const { fetchImpl } = github(releases("0.9.0"));
		expect(
			await availableUpdate(
				{ current: "0.8.0", channel: "stable", owner: "installer" },
				fetchImpl,
			),
		).toBe(null);
	});

	it("says nothing when current", async () => {
		const { fetchImpl } = github({ ...releases(CURRENT), ...files(CURRENT) });
		expect(await availableUpdate(nsis, fetchImpl)).toBe(null);
	});

	it("says nothing when GitHub refuses or can't be reached", async () => {
		expect(await availableUpdate(nsis, github({}).fetchImpl)).toBe(null);
		const offline = (async () => {
			throw new Error("ENOTFOUND");
		}) as typeof fetch;
		expect(await availableUpdate(nsis, offline)).toBe(null);
	});
});

describe("update check switches", () => {
	it("is off under PRISMALENS_UPDATE_CHECK=off or DO_NOT_TRACK", () => {
		expect(updateCheckEnabled({})).toBe(true);
		expect(updateCheckEnabled({ PRISMALENS_UPDATE_CHECK: "off" })).toBe(false);
		expect(updateCheckEnabled({ DO_NOT_TRACK: "1" })).toBe(false);
		expect(updateCheckEnabled({ DO_NOT_TRACK: "0" })).toBe(true);
	});
	it("compares release versions, nightlies included", () => {
		expect(isNewer("0.5.10", "0.5.9")).toBe(true);
		expect(isNewer("0.5.1", "0.5.1")).toBe(false);
		expect(isNewer("0.6.0-rc.1", "0.5.1")).toBe(false);
		expect(isNewer(NEXT, CURRENT)).toBe(true);
	});
});
