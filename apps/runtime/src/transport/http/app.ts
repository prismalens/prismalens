// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The Express app, built in one place: what runs before every request, then each controller's
 * routes behind its access check and rate limit, then the web page.
 */
import { type AnyProcedure, isProcedure, unlazy } from "@orpc/server";
import type { RouteMeta } from "@prismalens/wire";
import express, {
	type Express,
	type Request,
	type RequestHandler,
} from "express";
import type { AuthGuard } from "../../host/access/auth.guard.js";
import type { DeviceConnections } from "../../host/access/device-connections.js";
import { type HandlerRoute, routeOf } from "../../host/access/route-access.js";
import { API_GLOBAL_PREFIX } from "../../shared/constants/routes.js";
import { answerError, noRoute } from "./errors.js";
import { serveProcedure, toExpressPath } from "./procedure.js";
import type { HttpFace, ThrottleRule } from "./route.js";
import type { HttpServerHost } from "./server-host.js";
import { serveWebPage } from "./static.js";
import { throttle } from "./throttle.js";

export interface HttpRoute extends HandlerRoute {
	/** `Class.method`, with the procedure's key in a router. */
	name: string;
	controller: new (...args: never[]) => unknown;
	handler: string;
	/** The procedure's place in the router its method returns. */
	keys: string[];
	root: boolean;
	throttle?: ThrottleRule;
	serve: RequestHandler;
}

interface HttpController {
	http: HttpFace<Record<string, unknown>>;
}

async function procedures(
	router: unknown,
	keys: string[] = [],
): Promise<{ keys: string[]; procedure: AnyProcedure }[]> {
	const { default: found } = await unlazy(
		router as Parameters<typeof unlazy>[0],
	);
	if (isProcedure(found)) return [{ keys, procedure: found }];
	const all = await Promise.all(
		Object.entries(found as object).map(([key, child]) =>
			procedures(child, [...keys, key]),
		),
	);
	return all.flat();
}

/** The routes one controller serves. */
export async function routesOf(instance: object): Promise<HttpRoute[]> {
	const controller = instance.constructor as HttpRoute["controller"];
	const face = (controller as Partial<HttpController>).http;
	if (!face) return [];
	const methods = instance as Record<string, (...args: unknown[]) => unknown>;
	const { throttle } = face;
	const found: HttpRoute[] = [];
	for (const [handler, source] of Object.entries(face.routes)) {
		if (!source) continue;
		const shared = { controller, handler, ...(throttle ? { throttle } : {}) };
		if (source.kind === "plain") {
			found.push({
				...routeOf(
					face,
					source.method,
					source.path,
					source.access && { access: source.access },
				),
				...shared,
				name: `${controller.name}.${handler}`,
				keys: [],
				root: source.root,
				serve: async (req, res) => {
					const body = await methods[handler]?.(...source.args(req, res));
					if (body !== undefined) res.json(body);
				},
			});
			continue;
		}
		for (const { keys, procedure } of await procedures(methods[handler]?.())) {
			const { route, meta } = procedure["~orpc"];
			if (!route.path) continue;
			found.push({
				...routeOf(
					face,
					route.method ?? "POST",
					toExpressPath(route.path),
					meta as RouteMeta,
				),
				...shared,
				name: [`${controller.name}.${handler}`, ...keys].join("_"),
				keys,
				root: false,
				serve: serveProcedure(procedure),
			});
		}
	}
	return found;
}

/** A literal segment before `:id`, and `:id` before a wildcard: `/threads/feed` vs `/threads/:id`. */
const rank = (path: string) =>
	path
		.split("/")
		.map((s) => (s.startsWith("*") ? "2" : s.startsWith(":") ? "1" : "0"))
		.join("");

/** Where the site serves `route`. */
const servedAt = ({ root, path }: HttpRoute) =>
	root ? path : `/${API_GLOBAL_PREFIX}${path === "/" ? "" : path}`;

/**
 * Throws when one method and path is declared twice, as Express would only ever run the first.
 * Letter case doesn't tell them apart; a route that merely shadows another is allowed.
 */
function refuseDuplicates(routes: HttpRoute[]): void {
	const first = new Map<string, HttpRoute>();
	const found: string[] = [];
	for (const route of routes) {
		const key = `${route.method} ${servedAt(route).toLowerCase()}`;
		const earlier = first.get(key);
		if (!earlier) first.set(key, route);
		else
			found.push(
				`  - Duplicate route: ${route.method} ${servedAt(earlier)} is registered by both ${earlier.name} and ${route.name}.`,
			);
	}
	if (found.length)
		throw new Error(["Conflicting HTTP routes detected:", ...found].join("\n"));
}

/** Every route of `controllers`, in the order Express must try them. */
export async function httpRoutes(
	controllers: readonly object[],
): Promise<HttpRoute[]> {
	const routes = (await Promise.all(controllers.map(routesOf))).flat();
	routes.sort((a, b) => rank(a.path).localeCompare(rank(b.path)));
	refuseDuplicates(routes);
	return routes;
}

interface Served {
	controllers: readonly object[];
	guard: AuthGuard;
	deviceConnections: DeviceConnections;
	/** Its page is the handler ahead of every route. */
	outsideApps: { page: RequestHandler };
	http: HttpServerHost;
}

/**
 * Builds the app over the services and puts it on their server. `before` adds what runs ahead of every
 * route.
 */
export async function serveHttp(
	{ controllers, guard, deviceConnections, outsideApps, http }: Served,
	before: (app: Express) => void = () => {},
): Promise<Express> {
	const app = express();
	before(app);
	// Not a route: a route's own 404 would tell a build with outside apps off from an unknown path.
	app.use(outsideApps.page);
	// One counter per rule, which every route under that rule shares.
	const limits = new Map<ThrottleRule, RequestHandler[]>();
	const limited = (rule: ThrottleRule) => {
		const known = limits.get(rule) ?? throttle(rule);
		limits.set(rule, known);
		return known;
	};
	for (const route of await httpRoutes(controllers)) {
		const admit: RequestHandler = async (req, res, next) => {
			await guard.admit(route, req);
			const device = (req as Request).operator?.device.id;
			if (device && !res.destroyed)
				res.once(
					"close",
					deviceConnections.hold(device, () => res.destroy(), res),
				);
			next();
		};
		const chain = [
			admit,
			...(route.throttle ? limited(route.throttle) : []),
			route.serve,
		];
		const method = route.method.toLowerCase() as
			| "all"
			| "get"
			| "post"
			| "put"
			| "patch"
			| "delete";
		app[method](servedAt(route), ...chain);
	}
	await serveWebPage(app);
	// Elsewhere Express's own plain 404 answers.
	app.use(`/${API_GLOBAL_PREFIX}`, noRoute);
	app.all("/health", noRoute);
	app.use(answerError);

	http.server.on("request", app);
	return app;
}
