// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The route a request for another computer names, placed by this version's own contract. */
import { isContractProcedure } from "@orpc/contract";
import { contract, type RouteMeta } from "@prismalens/wire";
import { toExpressPath } from "../../transport/http/procedure.js";
import { type HandlerRoute, routeOf } from "../access/route-access.js";

/** The plain routes a page reads, which no contract lists; each is a GET any device may make. */
const PLAIN_READS = [
	"/repositories/:id/icon",
	"/images/:key",
	"/threads/:id/stream",
];

function declared(router: unknown): HandlerRoute[] {
	if (isContractProcedure(router)) {
		const { route, meta } = router["~orpc"];
		return route.path
			? [
					routeOf(
						{},
						route.method ?? "POST",
						toExpressPath(route.path),
						meta as RouteMeta,
					),
				]
			: [];
	}
	return Object.values(router as object).flatMap(declared);
}

const patterns = [
	...PLAIN_READS.map((path) => routeOf({}, "GET", path)),
	...declared(contract),
].map((route) => ({
	route,
	parts: route.path.split("/"),
	// Sorts literal before `:id` before `*path` at each step, as the server's own routes do.
	rank: route.path.replace(/[^/]+/g, (s) =>
		s[0] === "*" ? "2" : s[0] === ":" ? "1" : "0",
	),
}));

/** Null when this version knows no such route: a path it can't place has no level to hold a device to. */
export function routeFor(method: string, path: string): HandlerRoute | null {
	const asked = path.split("/");
	if (asked.slice(1).includes("")) return null;
	const [hit] = patterns
		.filter(
			({ route, parts }) =>
				route.method === method &&
				parts.every((part, i) =>
					/^[:*]/.test(part) ? i < asked.length : part === asked[i],
				) &&
				(parts.length === asked.length || parts.at(-1)?.startsWith("*")),
		)
		.sort((a, b) => (a.rank < b.rank ? -1 : 1));
	return hit?.route ?? null;
}
