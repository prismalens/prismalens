// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What every code-host adapter shares (#1122): the conditional GET, the bounded
 * readers of host JSON, check tallies and log tails. Nothing here names a host.
 */
import type {
	PrCheckRun,
	PrChecks,
	PrDetail,
	PrFile,
	PrPerson,
	PrReplyFailure,
	PrReview,
	PrReviewThread,
	PrState,
} from "@prismalens/contracts";
import {
	NO_CHECKS,
	PR_CHECK_RUNS_MAX,
	PR_FAILING_RUNS_MAX,
	PR_FILE_PATCH_MAX,
} from "@prismalens/contracts";
import type { AuthenticatedRequestFn } from "@prismalens/integrations";
import * as clock from "../../../core/clock.js";
import { TRUNCATED_HEADER } from "../../integrations/source-request.js";

export interface HostRead {
	title: string | null;
	state: PrState;
	review: PrReview;
	checks: PrChecks;
	conflicts: boolean | null;
	detail: PrDetail;
	/** The head commit, its branch and repository, and the branch it merges into. */
	headSha: string | null;
	headRef: string | null;
	headRepo: string | null;
	baseRef: string | null;
}

/** Per request path: the host's ETag and what PrismaLens read from that answer. */
export type EtagCache = Record<string, { etag: string; value: unknown }>;

/** The host refused or failed; the message is PrismaLens's own, never the host's text. */
/** A change request's head branch on the host: there or deleted, its tip, and how it last moved. */
export interface HeadRead {
	exists: boolean;
	sha: string | null;
	/** The host's own record says the last move was a force-push. */
	forcePushed: boolean;
}

/** A reply the host took, as the review row shows it. */
export interface ReplyPosted {
	author: string;
	excerpt: string;
	url?: string;
	/** GitLab's note id, from which the service builds the note's link. */
	noteId?: string;
	/** The comment as the activity read names it, so the watch can leave it out. */
	activity?: { source: string; id: number };
}

/** A write the host refused, by the cause the panel words (`PR_REPLY_FAILURES`). */
export class HostWriteError extends Error {
	constructor(
		readonly failure: PrReplyFailure,
		message: string,
		readonly status?: number,
	) {
		super(message);
		this.name = "HostWriteError";
	}
}

/** GitHub answers a secondary limit with a 403 whose message alone may name it. */
export function rateLimited(res: Response, said: string): boolean {
	return (
		res.status === 429 ||
		(res.status === 403 &&
			(rateLimitRetryAt(res) !== undefined ||
				res.headers.get("x-ratelimit-remaining") === "0" ||
				/rate limit/i.test(said)))
	);
}

/** An HTTP refusal of a write: a rate limit, no credential or scope, a locked conversation, or a plain no. */
export async function writeRefusal(res: Response): Promise<HostWriteError> {
	const text = (await res.text().catch(() => "")).slice(0, 2000);
	const said =
		/"(?:message|error_description|error)"\s*:\s*"([^"]{1,300})"/.exec(
			text,
		)?.[1] ?? `The git host answered ${res.status}.`;
	if (rateLimited(res, text)) return new HostWriteError("rejected", said, 429);
	if (/lock/i.test(text)) return new HostWriteError("locked", said, res.status);
	if (res.status === 401 || res.status === 403)
		return new HostWriteError("scope", said, res.status);
	if (res.status >= 500)
		return new HostWriteError("unreachable", said, res.status);
	return new HostWriteError("rejected", said, res.status);
}

/** A change request's review threads, and whether the host holds more than were read. */
export interface ReviewThreadsRead {
	threads: PrReviewThread[];
	truncated: boolean;
}

export class HostReadError extends Error {
	constructor(
		message: string,
		readonly status?: number,
		/** A rate limit's end, epoch ms, when the host named one (#1179 D2). */
		readonly retryAt?: number,
	) {
		super(message);
		this.name = "HostReadError";
	}
}

/** When a 403/429 says to come back: `retry-after` (seconds or an HTTP date), else `x-ratelimit-reset` at remaining 0. */
export function rateLimitRetryAt(
	res: Pick<Response, "status" | "headers">,
	now = clock.now(),
): number | undefined {
	if (res.status !== 403 && res.status !== 429) return undefined;
	// RFC 9110 §10.2.3: digits only, or an HTTP date; anything else falls through to the reset header.
	const header = res.headers.get("retry-after")?.trim() ?? "";
	if (/^\d+$/.test(header)) return now + Number(header) * 1000;
	// Date.parse reads "1.5" as a date: only a string with a month name and a time of day is one.
	const date =
		/[A-Za-z]{3}/.test(header) && /\d{1,2}:\d{2}:\d{2}/.test(header)
			? Date.parse(header)
			: Number.NaN;
	if (Number.isFinite(date)) return Math.max(now, date);
	const reset = Number(res.headers.get("x-ratelimit-reset"));
	if (
		res.headers.get("x-ratelimit-remaining") === "0" &&
		Number.isFinite(reset) &&
		reset > 0
	)
		return reset * 1000;
	return undefined;
}

/** One conditional GET: a 304 hands back what the earlier answer was read as. */
export async function cachedGet<T>(
	req: AuthenticatedRequestFn,
	path: string,
	cache: EtagCache,
	read: (body: unknown) => T,
): Promise<T> {
	const prior = cache[path];
	const res = await req("GET", path, {
		headers: {
			Accept: "application/json",
			...(prior ? { "If-None-Match": prior.etag } : {}),
		},
	});
	if (res.status === 304 && prior) return prior.value as T;
	if (!res.ok) {
		await res.body?.cancel();
		throw new HostReadError(
			`the git host answered ${res.status}`,
			res.status,
			rateLimitRetryAt(res),
		);
	}
	if (res.headers.get(TRUNCATED_HEADER))
		throw new HostReadError("the git host's answer was over 1 MB");
	let body: unknown;
	try {
		body = await res.json();
	} catch {
		throw new HostReadError("the git host's answer was not JSON");
	}
	const value = read(body);
	const etag = res.headers.get("etag");
	if (etag) cache[path] = { etag, value };
	else delete cache[path];
	return value;
}

export const obj = (v: unknown): Record<string, unknown> =>
	v && typeof v === "object" && !Array.isArray(v)
		? (v as Record<string, unknown>)
		: {};
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | null =>
	typeof v === "string" ? v : null;

/** Email-hash avatar services: loading one sends a commit email's hash to a third party (#1024 decision 11). */
const EMAIL_HASH_HOSTS = /(^|\.)(gravatar\.com|libravatar\.org)$/i;

/** An https image URL the host's API named; anything else, or an email-hash avatar, is dropped. */
export function imageUrl(v: unknown): string | undefined {
	const s = str(v);
	if (!s || s.length > 2000) return undefined;
	try {
		const u = new URL(s);
		return u.protocol === "https:" && !EMAIL_HASH_HOSTS.test(u.hostname)
			? s
			: undefined;
	} catch {
		return undefined;
	}
}

export function person(login: unknown, avatar: unknown): PrPerson | undefined {
	const name = str(login);
	if (!name) return undefined;
	const avatarUrl = imageUrl(avatar);
	return { login: name.slice(0, 200), ...(avatarUrl ? { avatarUrl } : {}) };
}

export const isPerson = (p: PrPerson | undefined): p is PrPerson => !!p;

export function branchPair(
	head: string | null,
	base: string | null,
): Pick<PrDetail, "headRef" | "baseRef"> {
	return {
		...(head ? { headRef: head.slice(0, 300) } : {}),
		...(base ? { baseRef: base.slice(0, 300) } : {}),
	};
}

export interface ChecksRead {
	complete?: boolean;
	checks: PrChecks;
	runs: PrCheckRun[];
}

const KEEP_ORDER: Record<PrCheckRun["state"], number> = {
	failing: 0,
	pending: 1,
	passing: 2,
	neutral: 3,
};

/**
 * Every failing run up to PR_FAILING_RUNS_MAX, then pending, passing and neutral up to
 * PR_CHECK_RUNS_MAX, in the host's order; counts come from the summary, not what is kept (#1176 D2).
 */
export function retained(runs: PrCheckRun[]): PrCheckRun[] {
	const sorted = [...runs].sort(
		(a, b) => KEEP_ORDER[a.state] - KEEP_ORDER[b.state],
	);
	const failing = sorted
		.filter((r) => r.state === "failing")
		.slice(0, PR_FAILING_RUNS_MAX);
	const rest = sorted
		.filter((r) => r.state !== "failing")
		.slice(0, PR_CHECK_RUNS_MAX);
	const picked = new Set([...failing, ...rest]);
	const kept = runs.filter((r) => picked.has(r));
	// A job whose workflow still runs can't be re-run yet; pending runs are always kept (#1176 D9).
	const waiting = new Set(
		kept.flatMap((r) => (r.state === "pending" && r.group ? [r.group] : [])),
	);
	return kept.map((r) =>
		r.rerunnable && r.group && waiting.has(r.group)
			? { ...r, rerunnable: false }
			: r,
	);
}

/** Summary counts cover every run; `retained` picks the ones kept by name. */
export function tally(runs: PrCheckRun[]): ChecksRead {
	if (!runs.length) return { checks: NO_CHECKS, runs: [] };
	const failed = runs.filter((r) => r.state === "failing").length;
	const pending = runs.filter((r) => r.state === "pending").length;
	const waiting = runs.filter((r) => r.waitingForUser).length;
	const skipped = runs.filter((r) => r.skipped).length;
	const cancelled = runs.filter(
		(r) => r.cancelled && r.state === "neutral",
	).length;
	return {
		checks: {
			state: failed ? "failing" : pending ? "pending" : "passing",
			total: runs.length,
			...(waiting ? { waiting } : {}),
			...(skipped ? { skipped } : {}),
			...(cancelled ? { cancelled } : {}),
			failed,
			pending,
		},
		runs: retained(runs),
	};
}

export type RunIdentity = Partial<
	Pick<
		PrCheckRun,
		| "id"
		| "appId"
		| "headSha"
		| "cancelled"
		| "required"
		| "skipped"
		| "waitingForUser"
		| "cancellationReason"
		| "rerunnable"
		| "group"
	>
> & {
	url?: string | null;
};

export const idOf = (v: unknown): string | undefined =>
	typeof v === "number" || (typeof v === "string" && v)
		? String(v).slice(0, 100)
		: undefined;

/** An http(s) link the host gave for a check's log; anything else is dropped. */
export function linkOf(v: unknown): string | undefined {
	const s = str(v);
	if (!s || s.length > 2000) return undefined;
	try {
		const u = new URL(s);
		return u.protocol === "https:" || u.protocol === "http:" ? s : undefined;
	} catch {
		return undefined;
	}
}

export function run(
	name: string | null,
	state: PrCheckRun["state"],
	appName?: string | null,
	appAvatarUrl?: string,
	identity: RunIdentity = {},
): PrCheckRun {
	const url = linkOf(identity.url);
	return {
		name: (name ?? "check").slice(0, 300),
		state,
		...(appName ? { appName: appName.slice(0, 200) } : {}),
		...(appAvatarUrl ? { appAvatarUrl } : {}),
		...(identity.id ? { id: identity.id } : {}),
		...(identity.appId ? { appId: identity.appId } : {}),
		...(identity.headSha ? { headSha: identity.headSha.slice(0, 64) } : {}),
		...(url ? { url } : {}),
		...(identity.skipped ? { skipped: true } : {}),
		...(identity.waitingForUser ? { waitingForUser: true } : {}),
		...(identity.required !== undefined ? { required: identity.required } : {}),
		...(identity.cancellationReason
			? { cancellationReason: identity.cancellationReason.slice(0, 300) }
			: {}),
		...(identity.cancelled ? { cancelled: true } : {}),
		...(identity.rerunnable ? { rerunnable: true } : {}),
		...(identity.group ? { group: identity.group.slice(0, 100) } : {}),
	};
}

export type SourceRead =
	{ kind: "ok"; value: ChecksRead } | { kind: "absent" } | { kind: "failed" };

/** 403 and 404 mean the token may not read that source; any other error means its answer is unknown. */
export async function readable(
	read: () => Promise<ChecksRead>,
): Promise<SourceRead> {
	try {
		return { kind: "ok", value: await read() };
	} catch (e) {
		if (e instanceof HostReadError && (e.status === 403 || e.status === 404))
			return { kind: "absent" };
		return { kind: "failed" };
	}
}

/**
 * Both sources' counts summed, so a failure or a pending result in either one shows.
 * A known failure stays failing; a source that failed, or one that is absent beside a
 * result that would read passing or none, makes the checks unknown.
 */
export function merged(...reads: SourceRead[]): ChecksRead {
	const got = reads.flatMap((r) => (r.kind === "ok" ? [r.value] : []));
	const sum = (k: Exclude<keyof PrChecks, "state">) =>
		got.reduce((n, r) => n + (r.checks[k] ?? 0), 0);
	const total = sum("total");
	const waiting = sum("waiting");
	const skipped = sum("skipped");
	const cancelled = sum("cancelled");
	const failed = sum("failed");
	const pending = sum("pending");
	const runs = retained(got.flatMap((r) => r.runs));
	const state: PrChecks["state"] = failed
		? "failing"
		: reads.some((r) => r.kind === "failed")
			? "unknown"
			: pending
				? "pending"
				: reads.some((r) => r.kind === "absent")
					? "unknown"
					: total
						? "passing"
						: "none";
	const incomplete = reads.some(
		(r) => r.kind !== "ok" || r.value.complete === false,
	);
	return {
		checks: {
			state:
				incomplete && (state === "passing" || state === "none")
					? "unknown"
					: state,
			total,
			failed,
			pending,
			...(waiting ? { waiting } : {}),
			...(skipped ? { skipped } : {}),
			...(cancelled ? { cancelled } : {}),
		},
		runs,
		...(incomplete ? { complete: false } : {}),
	};
}

/** A review or comment on a PR, by the host's id, as the PR status feed reads it (#1024 surface F). */
export interface PrActivityItem {
	/** Which of the host's id sequences `id` belongs to: ids only compare within one source. */
	source: string;
	id: number;
	login: string;
	bot: boolean;
	/** A review's verdict; absent on a comment. */
	verdict?: "approved" | "changes_requested" | "commented";
	body: string;
}

const numId = (v: unknown): number | null =>
	typeof v === "number" && Number.isSafeInteger(v) ? v : null;

export function items(
	body: unknown,
	source: PrActivityItem["source"],
	who: (o: Record<string, unknown>) => { login: string | null; bot: boolean },
	verdict?: (o: Record<string, unknown>) => PrActivityItem["verdict"] | null,
): PrActivityItem[] {
	const out: PrActivityItem[] = [];
	for (const raw of arr(body)) {
		const o = obj(raw);
		const id = numId(o.id);
		const { login, bot } = who(o);
		if (id === null || !login) continue;
		const v = verdict?.(o);
		if (v === null) continue;
		out.push({
			source,
			id,
			login: login.slice(0, 200),
			bot,
			...(v ? { verdict: v } : {}),
			body: (str(o.body) ?? "").slice(0, 2000),
		});
	}
	return out;
}

const CODE_SPANS = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
const HOST_MARKUP: [RegExp, string][] = [
	[/<!--[\s\S]*?(?:-->|$)/g, ""],
	[/<picture\b[\s\S]*?<\/picture\s*>/gi, ""],
	[/<img\b[^>]*>/gi, ""],
	[/<\/?details\b[^>]*>/gi, ""],
	[/<\/?summary\b[^>]*>/gi, "\n"],
];

/**
 * A host comment as plain text (#1176 D6): hidden markers, images and fold tags go, code
 * stays untouched, and nothing is entity-decoded. Repeated to a fixpoint, at most 5 passes.
 */
export function hostPlain(body: string, max = 600): string {
	const parts = body.split(CODE_SPANS);
	for (let i = 0; i < parts.length; i += 2) {
		let text = parts[i] ?? "";
		for (let pass = 0; pass < 5; pass++) {
			const next = HOST_MARKUP.reduce((t, [re, to]) => t.replace(re, to), text);
			if (next === text) break;
			text = next;
		}
		parts[i] = text;
	}
	const plain = parts
		.join("")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return cutAtWord(plain, max);
}

/** Cut at the last whitespace before `max`, with a trailing `…`. */
export function cutAtWord(text: string, max: number): string {
	if (text.length <= max) return text;
	const head = text.slice(0, max - 1);
	const at = head.search(/\s\S*$/);
	return `${(at > 0 ? head.slice(0, at) : head).trimEnd()}…`;
}

/** A review comment's opening, for the panel's excerpt. */
export function excerptOf(body: string | null): string {
	return (body ?? "").replace(/\r\n/g, "\n").trim().slice(0, 600);
}

export async function jsonOf(res: Response): Promise<unknown> {
	if (!res.ok) {
		await res.body?.cancel();
		throw new HostReadError(
			`the git host answered ${res.status}`,
			res.status,
			rateLimitRetryAt(res),
		);
	}
	try {
		return await res.json();
	} catch {
		throw new HostReadError("the git host's answer was not JSON");
	}
}

/** What a check's log read found: its failing step and last lines, or why there are none. */
export interface CheckLogRead {
	step: string | null;
	lines: string[];
	unavailable: string | null;
	/** The log ran past what the read keeps; only its end is in `lines`. */
	truncated?: boolean;
}

/** Lines a log tail keeps, ending at the last error line when the log marks one. */
export const LOG_TAIL_LINES = 40;
/** Bytes read of a log before giving up on reaching its end, and bytes kept of what was read. */
const LOG_SCAN_BYTES = 8 * 1024 * 1024;
const LOG_KEEP_BYTES = 64 * 1024;

/** How much of a log a read keeps: the panel's tail, or the whole log read in place (#1101 parity). */
export interface LogShape {
	lines: number;
	keepBytes: number;
	/** End a few lines after the last error mark, as the tail does. */
	cut: boolean;
	width: number;
}
export const LOG_TAIL: LogShape = {
	lines: LOG_TAIL_LINES,
	keepBytes: LOG_KEEP_BYTES,
	cut: true,
	width: 400,
};
export const LOG_FULL_LINES = 10_000;
export const LOG_FULL: LogShape = {
	lines: LOG_FULL_LINES,
	keepBytes: 1024 * 1024,
	cut: false,
	width: 2000,
};

// The runner's timestamp, colour codes and GitLab's section markers.
const ESC = String.fromCharCode(27);
const LOG_NOISE = new RegExp(
	String.raw`^\d{4}-\d\d-\d\dT[\d:.]+Z ?|${ESC}\[[0-9;]*[A-Za-z]|section_(start|end):\d+:[\w.-]+\r?`,
	"g",
);

/** The last lines of a log, cleaned, ending a few lines after its last error mark. */
export function logTail(
	text: string,
	n = LOG_TAIL_LINES,
	cut = true,
	width = 400,
): string[] {
	const lines = text
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((l) => l.replace(LOG_NOISE, "").trimEnd())
		.filter((l) => l && !/^##\[(end)?group\]/.test(l));
	let end = lines.length;
	if (cut)
		for (let i = lines.length - 1; i >= 0; i--)
			if (/^##\[error\]|^ERROR:/.test(lines[i] ?? "")) {
				end = Math.min(i + 3, lines.length);
				break;
			}
	return lines.slice(Math.max(0, end - n), end).map((l) => l.slice(0, width));
}

/** A log body's lines in a shape, and whether the log ran past what the shape keeps. */
export async function logLines(
	res: Response,
	shape: LogShape = LOG_TAIL,
): Promise<{ lines: string[]; truncated: boolean }> {
	const text = await readLogEnd(res, shape.keepBytes);
	const lines = logTail(text, shape.lines, shape.cut, shape.width);
	return {
		lines,
		truncated:
			Buffer.byteLength(text) >= shape.keepBytes || lines.length >= shape.lines,
	};
}

/** A log body's end: reads at most LOG_SCAN_BYTES and keeps the last `keep` bytes of them. */
export async function readLogEnd(
	res: Response,
	keep = LOG_KEEP_BYTES,
): Promise<string> {
	if (!res.body) return "";
	const reader = res.body.getReader();
	const kept: Uint8Array[] = [];
	let keptBytes = 0;
	let read = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done || !value) break;
		read += value.byteLength;
		kept.push(value);
		keptBytes += value.byteLength;
		while (kept.length > 1 && keptBytes - (kept[0]?.byteLength ?? 0) >= keep)
			keptBytes -= kept.shift()?.byteLength ?? 0;
		if (read >= LOG_SCAN_BYTES) {
			await reader.cancel();
			break;
		}
	}
	return new TextDecoder().decode(Buffer.concat(kept));
}

/** Plain reasons a log cannot be shown (#1101 category 15). */
export const LOG_UNAVAILABLE = {
	noAccess:
		"The git host gives logs only to a signed-in reader with access to its CI; this repository's token cannot read them.",
	gone: "The git host no longer keeps this log.",
	status:
		"This check is a commit status; its log is only on the check's own page.",
	none: "This check posts no log PrismaLens can read; open its page.",
	host: "The git host did not answer; try again in a minute.",
} as const;

/** A PR's changed files as an adapter read them (#1176 D14). */
export interface FilesRead {
	/** The commit the host itself says these files are of; null when it does not say one. */
	headSha: string | null;
	files: PrFile[];
	truncated: boolean;
}

/** Pages a files read walks, and the cap on what it keeps. */
export const FILES_PAGES = 3;

export function fileStatus(v: string | null): PrFile["status"] {
	switch (v) {
		case "added":
		case "modified":
		case "removed":
		case "renamed":
			return v;
		default:
			return "other";
	}
}

/** One changed file, its patch dropped when over the contract's cap. */
export function prFile(f: {
	path: string;
	previousPath?: string | null;
	status: PrFile["status"];
	additions: number;
	deletions: number;
	patch: string | null;
}): PrFile {
	return {
		path: f.path.slice(0, 1000),
		...(f.previousPath && f.previousPath !== f.path
			? { previousPath: f.previousPath.slice(0, 1000) }
			: {}),
		status: f.status,
		additions: Math.max(0, Math.trunc(f.additions)),
		deletions: Math.max(0, Math.trunc(f.deletions)),
		patch:
			f.patch !== null && f.patch.length <= PR_FILE_PATCH_MAX ? f.patch : null,
	};
}

/** A host's POST that changes nothing but asks it to act; throws `HostWriteError` on refusal. */
export async function hostPost(
	req: AuthenticatedRequestFn,
	path: string,
): Promise<void> {
	let res: Response;
	try {
		res = await req("POST", path, { headers: { Accept: "application/json" } });
	} catch {
		throw new HostWriteError("unreachable", "The git host did not answer.");
	}
	if (!res.ok) throw await writeRefusal(res);
	await res.body?.cancel();
}

/** How the API answers a log request: a redirect to the file, or a refusal. */
export type LogLocate = (
	path: string,
) => Promise<{ status: number; location: string | null }>;

/** The rows of a host's list answer; none when the host refused. */
export async function listOf(
	req: AuthenticatedRequestFn,
	path: string,
): Promise<Record<string, unknown>[]> {
	const res = await req("GET", path, {
		headers: { Accept: "application/json" },
	});
	if (!res.ok) {
		await res.body?.cancel();
		return [];
	}
	return arr(await res.json().catch(() => [])).map(obj);
}

/** How many requests a branch lookup reads before it asks for the open ones by themselves. */
export const BRANCH_REQUESTS = 20;

/**
 * The request a thread's branch stands for, from the repository's own, newest first: an open
 * one, else the newest that finished since the thread began. A reused name's older request is not it.
 */
export function branchRequest(
	own: { url: string | null; open: boolean; endedAt: string | null }[],
	since: Date,
): string | null {
	const found =
		own.find((r) => r.open) ??
		own.find((r) => !!r.endedAt && Date.parse(r.endedAt) >= since.getTime());
	return found?.url ?? null;
}
