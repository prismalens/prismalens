// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The update check shared by `pl up`'s notice and Settings → About (#606, #717):
 * a HEAD of the public GitHub releases redirect, no id, cached for a day in the
 * workspace. A release counts once its `SHA256SUMS` is attached. The nightly
 * channel lists GitHub's releases instead: nightlies are prereleases there, never on npm (#717).
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";
import type { UpdateChannel } from "./update-channel.js";
import {
	compareVersions,
	isNightlyVersion,
	isReleaseVersion,
	parseVersion,
} from "./version-order.js";

const RELEASES_LATEST_URL =
	"https://github.com/prismalens/prismalens/releases/latest";
// GitHub, not downloads.prismalens.io: a release is ready once GitHub has its SHA256SUMS, and
// the clients that download fall back to it.
const RELEASES_DOWNLOAD_URL =
	"https://github.com/prismalens/prismalens/releases/download";
export const RELEASES_URL = "https://github.com/prismalens/prismalens/releases";
const RELEASES_API_URL =
	"https://api.github.com/repos/prismalens/prismalens/releases?per_page=30";
const TIMEOUT_MS = 3_000;
const CACHE_FILE = "update-check.json";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const DESKTOP_UPDATE_CHECK = "prismalens:desktop-update-check";

/** `{checkedAt, latest, channel}` — the whole of what is kept on disk. */
export interface UpdateCheckCache {
	/** Epoch millis of the last completed check, successful or not. */
	checkedAt: number;
	/** Newest version seen on `channel`, or null when the last check could not tell. */
	latest: string | null;
	/** Ask again at this epoch millis instead of a day after `checkedAt`. */
	recheckAt?: number;
	/** The channel `latest` was read for; a cache written before channels is stable. */
	channel?: UpdateChannel;
	check?: "checked" | "failed" | "pending";
}

export { isNewer } from "./version-order.js";

/** `DO_NOT_TRACK` counts as set for anything but empty, `0`, `false`, `off`. */
export function doNotTrack(env: NodeJS.ProcessEnv): boolean {
	const value = env.DO_NOT_TRACK?.trim().toLowerCase();
	return (
		value !== undefined &&
		value !== "" &&
		!["0", "false", "off"].includes(value)
	);
}

/** Which switch turned the check off, or null when it may run. */
export function updateCheckDisabledBy(
	env: NodeJS.ProcessEnv,
): "PRISMALENS_UPDATE_CHECK" | "DO_NOT_TRACK" | null {
	if (env.PRISMALENS_UPDATE_CHECK === "off") return "PRISMALENS_UPDATE_CHECK";
	if (doNotTrack(env)) return "DO_NOT_TRACK";
	return null;
}

function cachePath(workspaceDir: string, nightlyOnly: boolean): string {
	return join(
		workspaceDir,
		nightlyOnly ? "update-check-nightly-package.json" : CACHE_FILE,
	);
}

/**
 * The cache, or null when it is absent, unreadable, not the shape above, or
 * written for another channel: a stable reader never sees a nightly answer.
 */
export function readCache(
	workspaceDir: string,
	channel: UpdateChannel = "stable",
	nightlyOnly = false,
): UpdateCheckCache | null {
	try {
		const raw: unknown = JSON.parse(
			readFileSync(cachePath(workspaceDir, nightlyOnly), "utf8"),
		);
		if (typeof raw !== "object" || raw === null) return null;
		const fields = raw as Record<string, unknown>;
		const { checkedAt, latest, recheckAt, check } = fields;
		if (typeof checkedAt !== "number" || !Number.isFinite(checkedAt)) {
			return null;
		}
		if (
			latest !== null &&
			(typeof latest !== "string" || !isReleaseVersion(latest))
		)
			return null;
		if ((fields.channel ?? "stable") !== channel) return null;
		const cache: UpdateCheckCache = { checkedAt, latest };
		if (fields.channel !== undefined) cache.channel = channel;
		if (check === "checked" || check === "failed" || check === "pending")
			cache.check = check;
		if (typeof recheckAt === "number" && Number.isFinite(recheckAt)) {
			cache.recheckAt = recheckAt;
		}
		return cache;
	} catch {
		return null;
	}
}

/** Best effort: a read-only or full disk must not affect the run. */
export function writeCache(
	workspaceDir: string,
	cache: UpdateCheckCache,
	nightlyOnly = false,
): void {
	try {
		writeFileSync(
			cachePath(workspaceDir, nightlyOnly),
			`${JSON.stringify(cache)}\n`,
			{
				mode: 0o600,
			},
		);
	} catch {
		// Nothing to do and nothing worth saying: the next run checks again.
	}
}

export function isStale(cache: UpdateCheckCache | null, now: number): boolean {
	if (cache === null) return true;
	if (cache.recheckAt !== undefined) return now >= cache.recheckAt;
	return now - cache.checkedAt >= CACHE_TTL_MS;
}

/**
 * The newest version on `channel`, or null on anything unexpected — the caller
 * treats that as "nothing to say". Stable HEADs the `releases/latest` redirect
 * and reads the tag out of `Location`: one request, no body, no rate limit.
 */
export async function fetchLatestVersion(
	fetchImpl: typeof fetch = fetch,
	channel: UpdateChannel = "stable",
	nightlyOnly = false,
): Promise<string | null> {
	if (channel === "nightly") return fetchNightlyVersion(fetchImpl, nightlyOnly);
	try {
		const res = await fetchImpl(RELEASES_LATEST_URL, {
			method: "HEAD",
			redirect: "manual",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (res.status < 300 || res.status >= 400) return null;
		const location = res.headers.get("location");
		if (!location) return null;
		const tag = /\/releases\/tag\/(.+)$/.exec(location)?.[1];
		if (!tag) return null;
		const version = parseVersion(decodeURIComponent(tag));
		return version && !isNightlyVersion(version) ? version : null;
	} catch {
		return null;
	}
}

/**
 * The highest release with its `SHA256SUMS` attached among GitHub's newest 30, nightly or
 * stable, so a nightly install moves to a stable release once one overtakes it. No token.
 */
async function fetchNightlyVersion(
	fetchImpl: typeof fetch,
	nightlyOnly: boolean,
): Promise<string | null> {
	try {
		const res = await fetchImpl(RELEASES_API_URL, {
			headers: { accept: "application/vnd.github+json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!res.ok) return null;
		const releases = (await res.json()) as {
			tag_name?: unknown;
			draft?: unknown;
			assets?: { name?: unknown }[];
		}[];
		const candidates = releases
			.filter(
				(r) =>
					r.draft === false && r.assets?.some((a) => a.name === "SHA256SUMS"),
			)
			.map((r) => parseVersion(String(r.tag_name)))
			.filter(
				(v): v is string => v !== null && (!nightlyOnly || isNightlyVersion(v)),
			);
		return candidates.sort((a, b) => compareVersions(b, a) ?? 0)[0] ?? null;
	} catch {
		return null;
	}
}

/**
 * True once `v<version>`'s `SHA256SUMS` is attached, which build-standalone-cli.yml does
 * about 20 minutes after the release publishes. A 302 means the asset exists. Asks the
 * mirror in `PRISMALENS_RELEASE_BASE_URL` when one is set, as npm's launcher does (#717).
 */
export async function releaseReady(
	version: string,
	fetchImpl: typeof fetch = fetch,
	env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
	return (await releaseReadiness(version, fetchImpl, env)) === "ready";
}

async function releaseReadiness(
	version: string,
	fetchImpl: typeof fetch,
	env: NodeJS.ProcessEnv = process.env,
): Promise<"ready" | "pending" | "failed"> {
	try {
		const base = new URL(
			env.PRISMALENS_RELEASE_BASE_URL || RELEASES_DOWNLOAD_URL,
		);
		const headers: Record<string, string> = {};
		if (base.username || base.password) {
			headers.authorization = `Basic ${Buffer.from(`${decodeURIComponent(base.username)}:${decodeURIComponent(base.password)}`).toString("base64")}`;
			base.username = "";
			base.password = "";
		}
		const url = `${base.href.replace(/\/+$/, "")}/v${encodeURIComponent(version)}/SHA256SUMS`;
		if (base.protocol === "file:")
			return existsSync(fileURLToPath(url)) ? "ready" : "pending";
		if (base.protocol !== "https:") return "failed";
		const res = await fetchImpl(url, {
			method: "HEAD",
			redirect: "manual",
			headers,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (res.status >= 200 && res.status < 400) return "ready";
		return res.status === 404 ? "pending" : "failed";
	} catch {
		return "failed";
	}
}

/** How soon to ask again when the newest release's downloads aren't attached yet. */
const NOT_READY_RETRY_MS = 60 * 60 * 1000;

/**
 * Refresh the day-long cache. A stable release whose `SHA256SUMS` isn't attached
 * yet is pending. Nightly checks attachment in the release list.
 */
export async function refreshUpdateCache(
	workspaceDir: string,
	fetchImpl: typeof fetch = fetch,
	now: number = Date.now(),
	channel: UpdateChannel = "stable",
	nightlyOnly = false,
): Promise<UpdateCheckCache> {
	const latest = await fetchLatestVersion(fetchImpl, channel, nightlyOnly);
	const check = latest
		? channel === "stable" && (await releaseReadiness(latest, fetchImpl))
		: "failed";
	const cache: UpdateCheckCache =
		check === "failed" || check === "pending"
			? {
					checkedAt: now,
					latest: null,
					check,
					...(check === "pending"
						? { recheckAt: now + NOT_READY_RETRY_MS }
						: {}),
					channel,
				}
			: { checkedAt: now, latest, channel };
	writeCache(workspaceDir, cache, nightlyOnly);
	return cache;
}

/** True for a stable or nightly version of the one grammar, written without a `v` (`0.5.4-nightly.20261111.1`). */
export function isExactVersion(version: string): boolean {
	return isReleaseVersion(version);
}

/** Each agent package's newest npm version and when it was read (#1180). */
export type AgentReleaseCache = Record<
	string,
	{ checkedAt: number; latest: string | null }
>;

/** The `latest` dist-tag of an npm package, or null on anything unexpected. */
export async function fetchNpmLatest(
	pkg: string,
	fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
	try {
		const res = await fetchImpl(`https://registry.npmjs.org/${pkg}/latest`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!res.ok) return null;
		const { version } = (await res.json()) as { version?: unknown };
		return typeof version === "string" && semver.valid(version)
			? version
			: null;
	} catch {
		return null;
	}
}

/**
 * The agents' npm releases, each read at most once a day, and only while update
 * checks are on: off, nothing is fetched and the cache is returned as is.
 */
export async function refreshAgentReleases(
	packages: readonly string[],
	cache: AgentReleaseCache,
	opts: { enabled: boolean; now: number; fetchImpl?: typeof fetch },
): Promise<AgentReleaseCache> {
	if (!opts.enabled) return cache;
	const next = { ...cache };
	for (const pkg of new Set(packages)) {
		const seen = cache[pkg];
		if (seen && opts.now - seen.checkedAt < CACHE_TTL_MS) continue;
		next[pkg] = {
			checkedAt: opts.now,
			latest: await fetchNpmLatest(pkg, opts.fetchImpl),
		};
	}
	return next;
}
