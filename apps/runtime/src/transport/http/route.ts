// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a controller declares about its HTTP face; `app.ts` reads it. */
import type { RouteAccess } from "@prismalens/wire";
import type { PreviewId } from "@prismalens/wire/config/previews";
import type { Request, Response } from "express";

export type RouteSource =
	/** The method returns a contract procedure, or a router of them; the contract names the paths. */
	| { kind: "contract" }
	| {
			kind: "plain";
			method: "GET" | "ALL";
			path: string;
			/** Served at the site root instead of under the API's prefix. */
			root: boolean;
			/** Absent: `view` for a GET, and no level for anything else. */
			access?: RouteAccess;
			args: (req: Request, res: Response) => unknown[];
	  };

/** The bucket a request counts against in the window `window`, or null when it is not limited. */
export type ThrottleRule = (req: Request, window: string) => string | null;

export const contract: RouteSource = { kind: "contract" };

export const plain = (
	method: "GET" | "ALL",
	path: string,
	args: (req: Request, res: Response) => unknown[] = () => [],
	{ root = false, access }: { root?: boolean; access?: RouteAccess } = {},
): RouteSource => ({
	kind: "plain",
	method,
	path,
	root,
	args,
	...(access ? { access } : {}),
});

/** A controller's HTTP face, the static `http` of its class. */
export interface HttpFace<Controller> {
	/** No sign-in is looked for on any of its routes. */
	open?: boolean;
	throttle?: ThrottleRule;
	/** The preview all its routes belong to; a contract route may name one in its `meta`. */
	preview?: PreviewId;
	/** What each method answers. Of two paths that rank alike, the first one here is tried first. */
	routes: { [Method in keyof Controller]?: RouteSource };
}
