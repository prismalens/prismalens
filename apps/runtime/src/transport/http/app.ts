// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The Express app, built in one place: what runs before every request, then each controller's
 * routes behind its access check and rate limit, then the web page.
 */
import type { INestApplicationContext } from "@nestjs/common";
import { ModulesContainer } from "@nestjs/core";
import { type AnyProcedure, isProcedure, unlazy } from "@orpc/server";
import type { RouteMeta } from "@prismalens/wire";
import express, { type Express, type RequestHandler } from "express";
import { AuthGuard } from "../../host/access/auth.guard.js";
import { type HandlerRoute, routeOf } from "../../host/access/route-access.js";
import { API_GLOBAL_PREFIX } from "../../shared/constants/routes.js";
import { OutsideAppsService } from "../tool-clients/outside-apps.service.js";
import { answerError, noRoute } from "./errors.js";
import { serveProcedure, toExpressPath } from "./procedure.js";
import { sourceOf, throttleOf, type ThrottleRule } from "./route.js";
import { HttpServerHost } from "./server-host.js";
import { serveWebPage } from "./static.js";
import { createThrottle } from "./throttle.js";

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

async function procedures(
	router: unknown,
	keys: string[] = [],
): Promise<{ keys: string[]; procedure: AnyProcedure }[]> {
	const { default: found } = await unlazy(router as never);
	if (isProcedure(found)) return [{ keys, procedure: found }];
	const all = await Promise.all(
		Object.entries(found as object).map(([key, child]) => procedures(child, [...keys, key])),
	);
	return all.flat();
}

/** The routes one controller serves. */
export async function routesOf(instance: object): Promise<HttpRoute[]> {
	const controller = instance.constructor as HttpRoute["controller"];
	const methods = instance as Record<string, (...args: unknown[]) => unknown>;
	const found: HttpRoute[] = [];
	for (const handler of Object.getOwnPropertyNames(controller.prototype)) {
		const fn = Object.getOwnPropertyDescriptor(controller.prototype, handler)?.value as object | undefined;
		const source = fn && sourceOf(fn);
		if (!fn || !source) continue;
		const throttle = throttleOf(controller, fn);
		const shared = { controller, handler, ...(throttle ? { throttle } : {}) };
		if (source.kind === "plain") {
			found.push({
				...routeOf(controller, fn, source.method, source.path),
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
				...routeOf(controller, fn, route.method ?? "POST", toExpressPath(route.path), meta as RouteMeta),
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
	path.split("/").map((s) => (s.startsWith("*") ? "2" : s.startsWith(":") ? "1" : "0")).join("");

/** Every route of the services `context` built, in the order Express must try them. */
export async function httpRoutes(context: INestApplicationContext): Promise<HttpRoute[]> {
	const modules = context.get(ModulesContainer, { strict: false });
	const controllers = new Set(
		[...modules.values()].flatMap((m) => [...m.controllers.values()].map((c) => c.instance as object)),
	);
	const routes = (await Promise.all([...controllers].map(routesOf))).flat();
	const seen = new Set<string>();
	for (const r of routes) {
		const key = `${r.method} ${r.root}${r.path}`;
		if (seen.has(key)) throw new Error(`Two routes are ${r.method} ${r.path}`);
		seen.add(key);
	}
	return routes.sort((a, b) => rank(a.path).localeCompare(rank(b.path)));
}

/**
 * Builds the app over `context` and puts it on its server. `before` adds what runs ahead of every
 * route. Closing `context` closes the server.
 */
export async function serveHttp(
	context: INestApplicationContext,
	before: (app: Express) => void = () => {},
): Promise<Express> {
	const app = express();
	before(app);
	// Not a route: a route's own 404 would tell a build with outside apps off from an unknown path.
	app.use(context.get(OutsideAppsService, { strict: false }).page);
	const guard = context.get(AuthGuard, { strict: false });
	const throttle = createThrottle();
	for (const route of await httpRoutes(context)) {
		const admit: RequestHandler = async (req, _res, next) => {
			await guard.admit(route, req);
			next();
		};
		const path = route.root ? route.path : `/${API_GLOBAL_PREFIX}${route.path === "/" ? "" : route.path}`;
		const chain = [admit, ...(route.throttle ? [throttle(route.throttle)] : []), route.serve];
		const method = route.method.toLowerCase() as "all" | "get" | "post" | "put" | "patch" | "delete";
		app[method](path, ...chain);
	}
	serveWebPage(app);
	app.use(noRoute);
	app.use(answerError);

	const host = context.get(HttpServerHost, { strict: false });
	host.server.on("request", app);
	// An application context has no server of its own: its `dispose` is where Nest's shutdown order
	// closes one, after the before-shutdown hooks and ahead of the database's disconnect.
	Object.assign(context, { dispose: () => host.close() });
	return app;
}
