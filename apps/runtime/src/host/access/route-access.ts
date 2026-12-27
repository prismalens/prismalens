// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The level a route declares, found from the route the router chose, never from the
 * request's URL: however the URL was spelled, the matched route carries one declaration.
 */
import { SetMetadata } from "@nestjs/common";
import type { RouteAccess, RouteMeta } from "@prismalens/wire";
import type { PreviewId } from "@prismalens/wire/config/previews";
import { ACCESS_SCOPE, OPERATE_SCOPE, READ_SCOPE } from "../auth/index.js";
import { OWNER_ONLY, VIEW_ONLY } from "./owner.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";

const ROUTE_PREVIEW_KEY = "routePreview";

/** The preview a plain route, or a whole controller, belongs to; a contract route says it in its `meta`. */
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
}

/**
 * One route of one controller method: `meta` is its contract's, and a GET that declares nothing is
 * `view`, anything else has no level.
 */
export function routeOf(
	controller: object,
	handler: object,
	method: string,
	path: string,
	meta?: RouteMeta,
): HandlerRoute {
	const preview: PreviewId | undefined =
		Reflect.getMetadata(ROUTE_PREVIEW_KEY, handler) ??
		Reflect.getMetadata(ROUTE_PREVIEW_KEY, controller) ??
		meta?.preview;
	const access = meta?.access ?? (method === "GET" ? "view" : null);
	const open = !!(
		Reflect.getMetadata(IS_PUBLIC_KEY, handler) ??
		Reflect.getMetadata(IS_PUBLIC_KEY, controller)
	);
	return {
		method,
		path: `/${path.replace(/^\/+|\/+$/g, "")}`,
		access,
		refusal: meta?.refusal ?? (access ? LEVELS[access].refusal : NO_LEVEL),
		open,
		...(preview ? { preview } : {}),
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
