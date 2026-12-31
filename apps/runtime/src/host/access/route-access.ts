// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The level a route declares, found from the route the router chose, never from the
 * request's URL: however the URL was spelled, the matched route carries one declaration.
 */
import type { RouteAccess, RouteMeta } from "@prismalens/wire";
import type { PreviewId } from "@prismalens/wire/config/previews";
import { ACCESS_SCOPE, OPERATE_SCOPE, READ_SCOPE } from "../auth/index.js";
import { OWNER_ONLY, VIEW_ONLY } from "./owner.js";

export const NO_LEVEL = "This route declares no access level.";
export const CANNOT_VIEW = "This device can't view runs.";

/** The scope each level takes, and what a device without it is told. */
const LEVELS: Record<RouteAccess, { scope: string; refusal: string }> = {
	view: { scope: READ_SCOPE, refusal: CANNOT_VIEW },
	answer: { scope: READ_SCOPE, refusal: CANNOT_VIEW },
	operate: { scope: OPERATE_SCOPE, refusal: VIEW_ONLY },
	owner: { scope: ACCESS_SCOPE, refusal: OWNER_ONLY },
};

export interface HandlerRoute {
	method: string;
	/** The pattern below the API's prefix. */
	path: string;
	access: RouteAccess | null;
	refusal: string;
	/** Public: no sign-in is looked for. */
	open: boolean;
	/** The preview it belongs to; the guard refuses it while that is off. */
	preview?: PreviewId;
	/** The caller has to send its device key (contracts/access.ts). */
	needsKey: boolean;
}

/**
 * One route of the controller that declares `face`: `meta` is its contract's, and a GET that
 * declares nothing is `view`, anything else has no level.
 */
export function routeOf(
	face: { open?: boolean; preview?: PreviewId },
	method: string,
	path: string,
	meta?: RouteMeta,
): HandlerRoute {
	const preview = face.preview ?? meta?.preview;
	const access = meta?.access ?? (method === "GET" ? "view" : null);
	return {
		method,
		path: `/${path.replace(/^\/+|\/+$/g, "")}`,
		access,
		refusal: meta?.refusal ?? (access ? LEVELS[access].refusal : NO_LEVEL),
		open: face.open ?? false,
		...(preview ? { preview } : {}),
		needsKey: access !== null && access !== "view" && !meta?.givesKey,
	};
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
