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
import { homeFile, UPDATE_PATHS } from "./home-tree.js";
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
// Each listed release carries its notes and assets (about 40 KB); ten cover more than a week of nightlies.
// Other prereleases can crowd a nightly off a page, so the lookup pages on, up to a limit.
const RELEASES_LIST_SIZE = 10;
const RELEASES_MAX_PAGES = 5;
const RELEASES_API_URL = `https://api.github.com/repos/prismalens/prismalens/releases?per_page=${RELEASES_LIST_SIZE}`;
const BACKGROUND_TIMEOUT_MS = 3_000;
// A requested check and the release list both need room for a slow connection.
const RELEASE_TIMEOUT_MS = 20_000;
type CheckMode = "manual" | "background";
const timeoutFor = (mode: CheckMode) =>
	mode === "manual" ? RELEASE_TIMEOUT_MS : BACKGROUND_TIMEOUT_MS;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const DESKTOP_UPDATE_CHECK = "prismalens:desktop-update-check";
/** The desktop app's browser tabs, on the same IPC as the update check (#1411); messages in contracts. */
export const DESKTOP_BROWSER = "prismalens:desktop-browser";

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

const cacheFile = (nightlyOnly: boolean): string =>
	nightlyOnly ? UPDATE_PATHS.checkNightlyPackage : UPDATE_PATHS.check;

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
			readFileSync(join(workspaceDir, cacheFile(nightlyOnly)), "utf8"),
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
			homeFile(workspaceDir, cacheFile(nightlyOnly)),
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

/** The newest version on `channel`, or why it could not be found. */
export type LatestLookup =
	{ version: string; reason?: undefined } | { version: null; reason: string };

/**
 * The newest version on `channel`, or null on anything unexpected — the caller
 * treats that as "nothing to say". `lookupLatestVersion` also says why.
 */
export async function fetchLatestVersion(
	fetchImpl: typeof fetch = fetch,
	channel: UpdateChannel = "stable",
	nightlyOnly = false,
): Promise<string | null> {
	return (await lookupLatestVersion(fetchImpl, channel, nightlyOnly)).version;
}

/**
 * Stable HEADs the `releases/latest` redirect and reads the tag out of `Location`:
 * one request, no body, no rate limit. Nightly reads GitHub's release list.
 */
export async function lookupLatestVersion(
	fetchImpl: typeof fetch = fetch,
	channel: UpdateChannel = "stable",
	nightlyOnly = false,
	mode: CheckMode = "manual",
): Promise<LatestLookup> {
	if (channel === "nightly")
		return lookupNightlyVersion(fetchImpl, nightlyOnly, mode);
	const timeout = timeoutFor(mode);
	try {
		const res = await fetchImpl(RELEASES_LATEST_URL, {
			method: "HEAD",
			redirect: "manual",
			signal: AbortSignal.timeout(timeout),
		});
		if (res.status < 300 || res.status >= 400)
			return { version: null, reason: httpReason(res) };
		const location = res.headers.get("location");
		const tag = location
			? /\/releases\/tag\/(.+)$/.exec(location)?.[1]
			: undefined;
		const version = tag ? parseVersion(decodeURIComponent(tag)) : null;
		return version && !isNightlyVersion(version)
			? { version }
			: {
					version: null,
					reason: `GitHub's latest release points at ${location ?? "nothing"}, not a stable version`,
				};
	} catch (error) {
		return { version: null, reason: fetchFailure(error, timeout) };
	}
}

/**
 * The highest release with its `SHA256SUMS` attached on the first page of GitHub's list that
 * has one, nightly or stable, so a nightly install moves to a stable release once one
 * overtakes it. No token.
 */
async function lookupNightlyVersion(
	fetchImpl: typeof fetch,
	nightlyOnly: boolean,
	mode: CheckMode,
): Promise<LatestLookup> {
	const timeout = timeoutFor(mode);
	let read = 0;
	for (let page = 1; page <= RELEASES_MAX_PAGES; page++) {
		let releases: {
			tag_name?: unknown;
			draft?: unknown;
			assets?: { name?: unknown }[];
		}[];
		try {
			const res = await fetchImpl(
				page === 1 ? RELEASES_API_URL : `${RELEASES_API_URL}&page=${page}`,
				{
					headers: { accept: "application/vnd.github+json" },
					signal: AbortSignal.timeout(timeout),
				},
			);
			if (!res.ok) return { version: null, reason: httpReason(res) };
			const body: unknown = await res.json();
			if (!Array.isArray(body))
				return {
					version: null,
					reason: "GitHub's release list was not a list",
				};
			releases = body;
		} catch (error) {
			return { version: null, reason: fetchFailure(error, timeout) };
		}
		read += releases.length;
		// An entry that is not a release object with an asset list is skipped, never thrown on.
		const candidates = releases
			.filter(
				(r) =>
					typeof r === "object" &&
					r !== null &&
					r.draft === false &&
					Array.isArray(r.assets) &&
					r.assets.some((a) => a?.name === "SHA256SUMS"),
			)
			.map((r) => parseVersion(String(r.tag_name)))
			.filter(
				(v): v is string => v !== null && (!nightlyOnly || isNightlyVersion(v)),
			);
		const version = candidates.sort((a, b) => compareVersions(b, a) ?? 0)[0];
		if (version) return { version };
		if (releases.length < RELEASES_LIST_SIZE)
			return notFound(read, nightlyOnly);
	}
	return notFound(read, nightlyOnly);
}

const notFound = (read: number, nightlyOnly: boolean): LatestLookup => ({
	version: null,
	reason: `none of GitHub's newest ${read} releases is a ${nightlyOnly ? "nightly " : ""}release with its downloads attached`,
});

/** An HTTP refusal in a person's words, with the rate limit's reset when that is the cause. */
function httpReason(res: Response): string {
	const reset = Number(res.headers.get("x-ratelimit-reset"));
	const limited =
		res.headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset);
	return `GitHub answered HTTP ${res.status}${limited ? `, rate limit used up until ${new Date(reset * 1000).toISOString()}` : ""}`;
}

/** A failed request or body read: a timeout, or the network error's own code and message. */
function fetchFailure(error: unknown, timeoutMs: number): string {
	const err = error as { name?: string; message?: string; cause?: unknown };
	if (err?.name === "TimeoutError")
		return `GitHub didn't answer within ${timeoutMs / 1000} s`;
	const cause = err?.cause as { code?: string; message?: string } | undefined;
	const detail = cause?.code ?? cause?.message ?? err?.message ?? String(error);
	return `the request to GitHub failed (${detail})`;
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

export async function releaseReadiness(
	version: string,
	fetchImpl: typeof fetch = fetch,
	env: NodeJS.ProcessEnv = process.env,
	mode: CheckMode = "manual",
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
			signal: AbortSignal.timeout(timeoutFor(mode)),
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
	mode: CheckMode = "background",
): Promise<UpdateCheckCache> {
	const { version: latest } = await lookupLatestVersion(
		fetchImpl,
		channel,
		nightlyOnly,
		mode,
	);
	const check = latest
		? channel === "stable" &&
			(await releaseReadiness(latest, fetchImpl, process.env, mode))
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
			signal: AbortSignal.timeout(BACKGROUND_TIMEOUT_MS),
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
