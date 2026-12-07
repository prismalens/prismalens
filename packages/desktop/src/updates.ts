// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The desktop app's "a newer PrismaLens is out" check (#717, #1239). It reads GitHub's public
 * releases list, with no id, on the channel saved in the workspace the app serves. A native
 * install is offered only a release that carries this OS's installer, linked directly.
 * Download-only installs and older native builds without updater metadata use this lookup.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type AppOwner,
	compareVersions,
	installOwnerEntry,
	isNewer,
	isNightlyVersion,
	managerPackage,
	parseVersion,
	type UpdateChannel,
	updateCheckDisabledBy,
} from "@prismalens/config";

const RELEASES = "https://github.com/prismalens/prismalens/releases";
const RELEASES_API =
	"https://api.github.com/repos/prismalens/prismalens/releases?per_page=30";
const TIMEOUT_MS = 5_000;

export { isNewer };

/** Off under `PRISMALENS_UPDATE_CHECK=off` or a truthy `DO_NOT_TRACK`, as in the CLI. */
export function updateCheckEnabled(env: NodeJS.ProcessEnv): boolean {
	return updateCheckDisabledBy(env) === null;
}

/** The version of the packed backend the app runs, from its package.json. */
export function backendVersion(backendMain: string): string | null {
	try {
		const pkg = JSON.parse(
			readFileSync(
				join(dirname(dirname(dirname(backendMain))), "package.json"),
				"utf8",
			),
		) as { version?: string };
		return pkg.version ?? null;
	} catch {
		return null;
	}
}

export function releaseUrl(version: string): string {
	return `${RELEASES}/tag/v${version}`;
}

/** What to offer: the version, the channel it was found on, and the page or file to open. */
export type Update = {
	version: string;
	channel: UpdateChannel;
	url: string;
	downloadAndInstall?: (stillSelected: () => boolean) => Promise<void>;
};

type Release = { tag_name?: unknown; draft?: unknown; assets?: unknown };
type Manifest = {
	artifacts?: {
		name?: unknown;
		os?: unknown;
		arch?: unknown;
		kind?: unknown;
		format?: unknown;
	}[];
};

/**
 * The versions newer than `current` that `channel` may offer, newest first. Stable offers
 * stables only; nightly offers both, so a stable that overtakes the newest nightly wins.
 */
export function candidates(
	releases: unknown,
	current: string,
	channel: UpdateChannel,
): string[] {
	if (!Array.isArray(releases)) return [];
	return (releases as Release[])
		.filter((r) => r?.draft === false && typeof r.tag_name === "string")
		.map((r) => parseVersion(r.tag_name as string))
		.filter(
			(v): v is string =>
				v !== null &&
				(channel === "nightly" || !isNightlyVersion(v)) &&
				isNewer(v, current),
		)
		.sort((a, b) => compareVersions(b, a) ?? 0);
}

/** The `name` line of a SHA256SUMS file, or null. */
export function sumFor(sums: string, name: string): string | null {
	for (const line of sums.split(/\r?\n/)) {
		const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
		if (m && m[2] === name) return (m[1] ?? "").toLowerCase();
	}
	return null;
}

/** This OS's installer in a release's manifest for a native owner, or null when it has none. */
export function nativeAsset(
	manifest: unknown,
	owner: AppOwner,
	platform: NodeJS.Platform,
	arch: string,
): string | null {
	const format = installOwnerEntry(owner).format;
	const rows = (manifest as Manifest | null)?.artifacts;
	if (!format || !Array.isArray(rows)) return null;
	const row = rows.find(
		(r) =>
			r?.kind === "installer" &&
			r.format === format &&
			r.os === platform &&
			r.arch === arch &&
			typeof r.name === "string",
	);
	return (row?.name as string | undefined) ?? null;
}

/** A check's answer: a release to offer, none eligible, or the lookup itself failed (#1239). */
export type UpdateCheck =
	| { kind: "found"; update: Update }
	| { kind: "none" }
	| { kind: "failed" };

/**
 * The newest release this copy may move to on `channel`. Every candidate needs its
 * `SHA256SUMS`; a native owner's also needs a manifest whose digest SHA256SUMS lists, a row for
 * this OS's installer with a digest there too, and that file answering a HEAD. A list that can't
 * be read, or a candidate skipped only because a server erred (not a 404), is `failed`, never
 * `none`, so no caller says "up to date" when it couldn't tell.
 */
export async function checkUpdate(
	input: {
		current: string;
		channel: UpdateChannel;
		owner: AppOwner;
		platform?: NodeJS.Platform;
		arch?: string;
	},
	fetchImpl: typeof fetch = fetch,
): Promise<UpdateCheck> {
	const platform = input.platform ?? process.platform;
	const arch = input.arch ?? process.arch;
	const request = (url: string, init: RequestInit = {}) =>
		fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
	const ok = (res: Response) => res.status >= 200 && res.status < 400;
	// A 404 is a missing file, so that release is skipped; any other error may hide a release.
	let unsure = false;
	const skip = (res: Response) => {
		if (res.status !== 404) unsure = true;
	};
	try {
		const res = await request(RELEASES_API, {
			headers: { accept: "application/vnd.github+json" },
		});
		if (!res.ok) return { kind: "failed" };
		const releases: unknown = await res.json();
		if (!Array.isArray(releases)) return { kind: "failed" };
		const nightlyOnly =
			input.channel === "nightly" && !!managerPackage(input.owner, "nightly");
		for (const version of candidates(releases, input.current, input.channel)) {
			if (nightlyOnly && !isNightlyVersion(version)) continue;
			const download = `${RELEASES}/download/v${version}`;
			const sumsRes = await request(`${download}/SHA256SUMS`);
			if (!sumsRes.ok) {
				skip(sumsRes);
				continue;
			}
			const sums = await sumsRes.text();
			const found = (url: string): UpdateCheck => ({
				kind: "found",
				update: { version, channel: input.channel, url },
			});
			if (!installOwnerEntry(input.owner).format)
				return found(releaseUrl(version));
			const manifestRes = await request(`${download}/release-artifacts.json`);
			if (!manifestRes.ok) {
				skip(manifestRes);
				continue;
			}
			const bytes = Buffer.from(await manifestRes.arrayBuffer());
			const digest = createHash("sha256").update(bytes).digest("hex");
			if (sumFor(sums, "release-artifacts.json") !== digest) continue;
			const name = nativeAsset(
				JSON.parse(bytes.toString("utf8")),
				input.owner,
				platform,
				arch,
			);
			if (!name || !sumFor(sums, name)) continue;
			const url = `${download}/${encodeURIComponent(name)}`;
			const head = await request(url, { method: "HEAD", redirect: "manual" });
			if (!ok(head)) {
				skip(head);
				continue;
			}
			return found(url);
		}
		return unsure ? { kind: "failed" } : { kind: "none" };
	} catch {
		return { kind: "failed" };
	}
}

/** `checkUpdate`'s release, or null when there is none or the lookup failed. */
export async function availableUpdate(
	input: Parameters<typeof checkUpdate>[0],
	fetchImpl: typeof fetch = fetch,
): Promise<Update | null> {
	const result = await checkUpdate(input, fetchImpl);
	return result.kind === "found" ? result.update : null;
}
