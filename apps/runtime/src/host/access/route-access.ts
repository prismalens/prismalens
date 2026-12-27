// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The level a route declares, found from the handler the router chose, never from the
 * request's URL: however the URL was spelled, the matched handler carries one declaration.
 */
import { RequestMethod, SetMetadata } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { toNestPattern } from "@orpc/nest";
import { contract, type RouteAccess, type RouteMeta } from "@prismalens/wire";
import type { PreviewId } from "@prismalens/wire/config/previews";
import { ACCESS_SCOPE, OPERATE_SCOPE, READ_SCOPE } from "../auth/index.js";
import { OWNER_ONLY, VIEW_ONLY } from "./owner.js";

const ROUTE_ACCESS_KEY = "routeAccess";

/** The level of a plain Nest route, which has no contract to declare it in. */
export const Access = (access: RouteAccess, refusal?: string) =>
	SetMetadata(ROUTE_ACCESS_KEY, {
		access,
		...(refusal ? { refusal } : {}),
	} satisfies RouteMeta);

const ROUTE_PREVIEW_KEY = "routePreview";

/** The preview a plain Nest route, or a whole controller, belongs to; a contract route says it in its `meta`. */
export const PartOfPreview = (id: PreviewId) =>
	SetMetadata(ROUTE_PREVIEW_KEY, id);

export const NO_LEVEL = "This route declares no access level.";
export const CANNOT_VIEW = "This device can't view runs.";

/** The scope each level takes, and what a device without it is told. */
const LEVELS: Record<RouteAccess, { scope: string; refusal: string }> = {
	view: { scope: READ_SCOPE, refusal: CANNOT_VIEW },
	answer: { scope: READ_SCOPE, refusal: CANNOT_VIEW },
	operate: { scope: OPERATE_SCOPE, refusal: VIEW_ONLY },
	owner: { scope: ACCESS_SCOPE, refusal: OWNER_ONLY },
};

interface ContractRoute {
	"~orpc": { route: { method?: string; path?: string }; meta: RouteMeta };
}

/** Every contract route's declaration, by the method and pattern Nest registers it under. */
const declared = new Map<string, RouteMeta>();
const read = (router: object): void => {
	for (const child of Object.values(router) as object[]) {
		if (!("~orpc" in child)) {
			read(child);
			continue;
		}
		const { route, meta } = (child as ContractRoute)["~orpc"];
		if (!route.path) continue;
		const key = `${route.method ?? "POST"} ${toNestPattern(route.path as `/${string}`)}`;
		if (declared.has(key)) throw new Error(`Two contract routes are ${key}`);
		declared.set(key, meta);
	}
};
read(contract);

export interface HandlerRoute {
	method: string;
	/** The pattern below the API's prefix. */
	path: string;
	access: RouteAccess | null;
	refusal: string;
	/** The preview it belongs to; the guard refuses it while that is off. */
	preview?: PreviewId;
}

const under = (prefix: unknown, path: unknown) =>
	`/${[prefix, path]
		.map((p) => String(p ?? "").replace(/^\/+|\/+$/g, ""))
		.filter(Boolean)
		.join("/")}`;

/** The route of one controller method: a GET that declares nothing is `view`, anything else has no level. */
export function routeOf(controller: object, handler: object): HandlerRoute {
	const method =
		RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number] ??
		"unknown";
	const path = under(
		Reflect.getMetadata(PATH_METADATA, controller),
		Reflect.getMetadata(PATH_METADATA, handler),
	);
	const meta: RouteMeta | undefined =
		Reflect.getMetadata(ROUTE_ACCESS_KEY, handler) ??
		Reflect.getMetadata(ROUTE_ACCESS_KEY, controller) ??
		declared.get(`${method} ${path}`);
	const preview: PreviewId | undefined =
		Reflect.getMetadata(ROUTE_PREVIEW_KEY, handler) ??
		Reflect.getMetadata(ROUTE_PREVIEW_KEY, controller) ??
		meta?.preview;
	return levelled(method, path, meta, preview);
}

function levelled(
	method: string,
	path: string,
	meta: RouteMeta | undefined,
	preview = meta?.preview,
): HandlerRoute {
	const access = meta?.access ?? (method === "GET" ? "view" : null);
	return {
		method,
		path,
		access,
		refusal: meta?.refusal ?? (access ? LEVELS[access].refusal : NO_LEVEL),
		...(preview ? { preview } : {}),
	};
}

/** The plain Nest routes a page reads, which no contract lists; each is a GET any device may make. */
const PLAIN_READS = [
	"GET /repositories/:id/icon",
	"GET /images/:key",
	"GET /threads/:id/stream",
];
const patterns = [...PLAIN_READS, ...declared.keys()].map((key) => {
	const [method = "", path = ""] = key.split(" ");
	// Sorts literal before `:id` before `*path` at each step, as Nest's "specificity" order matches.
	const rank = path.replace(/[^/]+/g, (s) =>
		s[0] === "*" ? "2" : s[0] === ":" ? "1" : "0",
	);
	return { key, method, path, parts: path.split("/"), rank };
});

/**
 * The route a request for another computer names, by method and path below the API's prefix.
 * Null when this version knows none: a path it can't place has no level to hold a device to.
 */
export function routeFor(method: string, path: string): HandlerRoute | null {
	const asked = path.split("/");
	if (asked.slice(1).includes("")) return null;
	const [hit] = patterns
		.filter(
			(p) =>
				p.method === method &&
				p.parts.every((part, i) =>
					/^[:*]/.test(part) ? i < asked.length : part === asked[i],
				) &&
				(p.parts.length === asked.length || p.parts.at(-1)?.startsWith("*")),
		)
		.sort((a, b) => (a.rank < b.rank ? -1 : 1));
	return hit ? levelled(method, hit.path, declared.get(hit.key)) : null;
}

/** Why a device with `scopes` may not call `route`, or null when it may. */
export function refusalOf(
	route: HandlerRoute,
	scopes: readonly string[],
): string | null {
	if (!scopes.includes(READ_SCOPE)) return CANNOT_VIEW;
	if (route.access && scopes.includes(LEVELS[route.access].scope)) return null;
	return route.refusal;
}

/** The scopes of a device that holds `access` and nothing above it. */
export const scopesFor = (access: RouteAccess): string[] => [
	...new Set([READ_SCOPE, LEVELS[access].scope]),
];
