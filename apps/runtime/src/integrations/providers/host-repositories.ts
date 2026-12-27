// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Add project → From a code host (#1024 E): one page of the repositories a token can
 * see, most recently pushed first. The caller signs each request; this builds paths from
 * the code-host registry and reads answers. A token's check is this same listing.
 */

import {
	apiBaseOf,
	type CodeHostMember,
	codeHostFor,
	memberOf,
} from "@prismalens/wire/config/code-hosts";

export interface HostRepositoryRow {
	fullName: string;
	url: string;
	private: boolean;
	pushedAt: string | null;
	description?: string;
	language?: string;
	topics?: string[];
	archived?: boolean;
	ownerAvatarUrl?: string;
}

export interface HostRepositoryPage {
	repositories: HostRepositoryRow[];
	hasMore: boolean;
}

/** GETs `path` (absolute URL) with the host's credential and returns the parsed JSON. */
export type HostGet = (url: string) => Promise<unknown>;

export interface HostListOptions {
	search?: string;
	page?: number;
	/** The non-secret fields the host's scheme declares, such as a Bitbucket workspace. */
	fields?: Readonly<Record<string, string | undefined>>;
}

/** The host answered in a way only one of its declared fields can fix. */
export class HostFieldNeeded extends Error {
	constructor(
		readonly field: string,
		message: string,
	) {
		super(message);
	}
}

/** What `get` throws for a non-2xx answer, so a lister can tell a refusal from a gap. */
export class HostAnswerError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export const HOST_PAGE_SIZE = 30;
/** GitHub's search API covers all of GitHub, so a search scans this many of the user's repos instead. */
const GITHUB_SCAN_PAGE = 100;
const GITHUB_SCAN_PAGES = 3;

const text = (v: unknown): string | undefined =>
	typeof v === "string" && v.trim() ? v : undefined;

/** The words a person tags a repository with; absent with none. */
function words(v: unknown): string[] | undefined {
	const all = Array.isArray(v) ? v.flatMap((t) => text(t) ?? []) : [];
	return all.length ? all : undefined;
}

/** Only an https image URL is passed on; anything else is dropped. */
function httpsUrl(v: unknown, base?: string): string | undefined {
	const raw = text(v);
	if (!raw) return undefined;
	try {
		const url = new URL(raw, base);
		return url.protocol === "https:" ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

/** A clone URL never carries the user name Bitbucket puts in it. */
function cloneUrl(v: unknown): string | null {
	const raw = text(v);
	if (!raw) return null;
	try {
		const url = new URL(raw);
		if (url.protocol !== "https:") return null;
		url.username = "";
		url.password = "";
		return url.toString();
	} catch {
		return null;
	}
}

type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === "object" ? (v as Row) : {});

function github(rows: unknown[]): HostRepositoryRow[] {
	return rows.flatMap((r) => {
		const row = obj(r);
		const url = cloneUrl(row.clone_url);
		const fullName = text(row.full_name);
		if (!url || !fullName) return [];
		return [
			{
				fullName,
				url,
				private: row.private === true,
				pushedAt: text(row.pushed_at) ?? null,
				description: text(row.description),
				language: text(row.language),
				topics: words(row.topics),
				archived: row.archived === true || undefined,
				ownerAvatarUrl: httpsUrl(obj(row.owner).avatar_url),
			},
		];
	});
}

function gitlab(rows: unknown[], origin: string): HostRepositoryRow[] {
	return rows.flatMap((r) => {
		const row = obj(r);
		const url = cloneUrl(row.http_url_to_repo);
		const fullName = text(row.path_with_namespace);
		if (!url || !fullName) return [];
		return [
			{
				fullName,
				url,
				private: row.visibility !== "public",
				pushedAt: text(row.last_activity_at) ?? null,
				description: text(row.description),
				topics: words(row.topics),
				archived: row.archived === true || undefined,
				ownerAvatarUrl: httpsUrl(obj(row.namespace).avatar_url, origin),
			},
		];
	});
}

function bitbucket(rows: unknown[]): HostRepositoryRow[] {
	return rows.flatMap((r) => {
		const row = obj(r);
		const clone = (
			Array.isArray(obj(row.links).clone)
				? (obj(row.links).clone as unknown[])
				: []
		)
			.map(obj)
			.find((c) => c.name === "https");
		const url = cloneUrl(clone?.href);
		const fullName = text(row.full_name);
		if (!url || !fullName) return [];
		return [
			{
				fullName,
				url,
				private: row.is_private === true,
				pushedAt: text(row.updated_on) ?? null,
				description: text(row.description),
				language: text(row.language),
				ownerAvatarUrl: httpsUrl(obj(obj(obj(row.owner).links).avatar).href),
			},
		];
	});
}

type Lister = (
	apiBase: string,
	host: string,
	get: HostGet,
	opts: HostListOptions,
) => Promise<HostRepositoryPage>;

async function listGithub(
	apiBase: string,
	_host: string,
	get: HostGet,
	opts: HostListOptions,
): Promise<HostRepositoryPage> {
	const search = opts.search?.trim().toLowerCase();
	const url = (perPage: number, page: number) => {
		const q = new URLSearchParams({
			per_page: String(perPage),
			page: String(page),
			sort: "pushed",
			direction: "desc",
			affiliation: "owner,collaborator,organization_member",
		});
		return `${apiBase}/user/repos?${q}`;
	};
	if (!search) {
		const body = await get(url(HOST_PAGE_SIZE, opts.page ?? 1));
		const rows = Array.isArray(body) ? body : [];
		return {
			repositories: github(rows),
			hasMore: rows.length >= HOST_PAGE_SIZE,
		};
	}
	// GitHub's search API covers all of GitHub, so a search filters whole pages of the user's own repos.
	const matches: HostRepositoryRow[] = [];
	for (let page = 1; page <= GITHUB_SCAN_PAGES; page++) {
		const body = await get(url(GITHUB_SCAN_PAGE, page));
		const rows = Array.isArray(body) ? body : [];
		matches.push(
			...github(rows).filter((r) =>
				[r.fullName, r.description, ...(r.topics ?? [])].some((t) =>
					t?.toLowerCase().includes(search),
				),
			),
		);
		if (rows.length < GITHUB_SCAN_PAGE) break;
	}
	const start = ((opts.page ?? 1) - 1) * HOST_PAGE_SIZE;
	return {
		repositories: matches.slice(start, start + HOST_PAGE_SIZE),
		hasMore: matches.length > start + HOST_PAGE_SIZE,
	};
}

async function listGitlab(
	apiBase: string,
	host: string,
	get: HostGet,
	opts: HostListOptions,
): Promise<HostRepositoryPage> {
	const q = new URLSearchParams({
		membership: "true",
		order_by: "last_activity_at",
		sort: "desc",
		per_page: String(HOST_PAGE_SIZE),
		page: String(opts.page ?? 1),
	});
	const search = opts.search?.trim();
	if (search) q.set("search", search);
	const body = await get(`${apiBase}/projects?${q}`);
	const rows = Array.isArray(body) ? body : [];
	return {
		repositories: gitlab(rows, `https://${host.toLowerCase()}`),
		hasMore: rows.length >= HOST_PAGE_SIZE,
	};
}

/** The most a page of Bitbucket's answers holds; a listing reads in pages this size. */
const BITBUCKET_PAGELEN = 100;
/** Pages of `/user/workspaces` read before asking for the workspace instead (10,000 workspaces). */
const BITBUCKET_WORKSPACE_PAGES = 100;
/** Workspaces read at once. */
const BITBUCKET_CONCURRENCY = 5;

/** Follows `next` from `url` until `need` rows are read or `maxPages` pages; `more` says rows remain. */
async function readPages(
	get: HostGet,
	url: string,
	need: number,
	maxPages = Number.POSITIVE_INFINITY,
): Promise<{ rows: unknown[]; more: boolean }> {
	const rows: unknown[] = [];
	let next: string | undefined = url;
	for (let pages = 0; next && rows.length < need && pages < maxPages; pages++) {
		const body = obj(await get(next));
		if (Array.isArray(body.values)) rows.push(...body.values);
		next = text(body.next);
	}
	return { rows, more: !!next };
}

/** `fn` over `items`, `limit` at a time, results in order. */
async function inBatches<T, R>(
	items: readonly T[],
	limit: number,
	fn: (t: T) => Promise<R>,
): Promise<R[]> {
	const out: R[] = [];
	for (let i = 0; i < items.length; i += limit)
		out.push(...(await Promise.all(items.slice(i, i + limit).map(fn))));
	return out;
}

/**
 * Bitbucket retired the cross-workspace `/2.0/repositories` listing, so repositories are read
 * per workspace: the one the token names, else every one `/2.0/user/workspaces` lists (an
 * access token, bound to one workspace, may not call it). Page N of the merged, newest-first
 * list needs each workspace's newest N pages, so it reads those, merges, sorts, then slices.
 */
async function listBitbucket(
	apiBase: string,
	_host: string,
	get: HostGet,
	opts: HostListOptions,
): Promise<HostRepositoryPage> {
	const named = opts.fields?.workspace?.trim();
	let slugs: string[];
	if (named) slugs = [named];
	else {
		let listed: { rows: unknown[]; more: boolean };
		try {
			listed = await readPages(
				get,
				`${apiBase}/user/workspaces?pagelen=${BITBUCKET_PAGELEN}`,
				Number.POSITIVE_INFINITY,
				BITBUCKET_WORKSPACE_PAGES,
			);
		} catch (error) {
			if (error instanceof HostAnswerError && error.status === 403)
				throw new HostFieldNeeded(
					"workspace",
					"This token can't list workspaces. Add its workspace on Details, then test again.",
				);
			throw error;
		}
		if (listed.more)
			throw new HostFieldNeeded(
				"workspace",
				"This token sees too many workspaces to list them all. Add the one to pick from on Details.",
			);
		slugs = listed.rows
			.map((v) => text(obj(obj(v).workspace).slug))
			.filter((s): s is string => !!s);
	}
	const page = opts.page ?? 1;
	const q = new URLSearchParams({
		sort: "-updated_on",
		pagelen: String(BITBUCKET_PAGELEN),
	});
	// An access token is a bot with no role of its own; only a listing across workspaces filters by role.
	if (!named) q.set("role", "member");
	const search = opts.search?.trim();
	if (search) {
		const words = search.replace(/["\\]/g, "");
		q.set("q", `name ~ "${words}" OR description ~ "${words}"`);
	}
	const end = page * HOST_PAGE_SIZE;
	const read = await inBatches(slugs, BITBUCKET_CONCURRENCY, (s) =>
		readPages(
			get,
			`${apiBase}/repositories/${encodeURIComponent(s)}?${q}`,
			end,
		),
	);
	const merged = bitbucket(read.flatMap((r) => r.rows)).sort(
		(a, b) =>
			(b.pushedAt ?? "").localeCompare(a.pushedAt ?? "") ||
			a.fullName.localeCompare(b.fullName),
	);
	return {
		repositories: merged.slice(end - HOST_PAGE_SIZE, end),
		hasMore: merged.length > end || read.some((r) => r.more),
	};
}

/** One lister per registry member: a member with none fails to type-check. */
const LISTERS: Record<CodeHostMember, Lister> = {
	github: listGithub,
	gitlab: listGitlab,
	bitbucket: listBitbucket,
};

export async function listHostRepositories(
	host: string,
	get: HostGet,
	opts: HostListOptions = {},
): Promise<HostRepositoryPage> {
	const member = codeHostFor(host);
	const list = LISTERS[memberOf(member) as CodeHostMember];
	return list(apiBaseOf(member, host), host, get, opts);
}

/** A token's check: the first page of the same listing Add project shows. */
export const verifyHostToken = (
	host: string,
	get: HostGet,
	fields?: HostListOptions["fields"],
): Promise<HostRepositoryPage> =>
	listHostRepositories(host, get, { page: 1, fields });
