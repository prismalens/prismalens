// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The Express app, built in one place: what runs before every request, then each controller's
 * routes behind its access check and rate limit, then the web page.
 */
import type { INestApplicationContext } from "@nestjs/common";
import { ModulesContainer } from "@nestjs/core";
import { ThrottlerStorageService } from "@nestjs/throttler";
import { type AnyProcedure, isProcedure, unlazy } from "@orpc/server";
import type { RouteMeta } from "@prismalens/wire";
import express, { type Express, type RequestHandler } from "express";
import { AuthGuard } from "../../host/access/auth.guard.js";
import { type HandlerRoute, routeOf } from "../../host/access/route-access.js";
import { API_GLOBAL_PREFIX } from "../../shared/constants/routes.js";
import { answerError, noRoute } from "./errors.js";
import { serveProcedure, toExpressPath } from "./procedure.js";
import { sourceOf, type ThrottleRule, throttleOf } from "./route.js";
import { FIRST_PAGE, HttpServerHost } from "./server-host.js";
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
		Object.entries(found as object).map(([key, child]) =>
			procedures(child, [...keys, key]),
		),
	);
	return all.flat();
}

/** The routes one controller serves. */
export async function routesOf(instance: object): Promise<HttpRoute[]> {
	const controller = instance.constructor as HttpRoute["controller"];
	const methods = instance as Record<string, (...args: unknown[]) => unknown>;
	const found: HttpRoute[] = [];
	for (const handler of Object.getOwnPropertyNames(controller.prototype)) {
		const fn = Object.getOwnPropertyDescriptor(controller.prototype, handler)
			?.value as object | undefined;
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
				...routeOf(
					controller,
					fn,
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

/** Every route of the services `context` built, in the order Express must try them. */
export async function httpRoutes(
	context: INestApplicationContext,
): Promise<HttpRoute[]> {
	const modules = context.get(ModulesContainer, { strict: false });
	const controllers = new Set(
		[...modules.values()].flatMap((m) =>
			[...m.controllers.values()].map((c) => c.instance as object),
		),
	);
	const routes = (await Promise.all([...controllers].map(routesOf))).flat();
	routes.sort((a, b) => rank(a.path).localeCompare(rank(b.path)));
	refuseDuplicates(routes);
	return routes;
}

/**
 * Builds the app over `context` and puts it on its server. `before` adds what runs ahead of every
 * route.
 */
export async function serveHttp(
	context: INestApplicationContext,
	before: (app: Express) => void = () => {},
): Promise<Express> {
	const app = express();
	before(app);
	// Not a route: a route's own 404 would tell a build with outside apps off from an unknown path.
	app.use(context.get<RequestHandler>(FIRST_PAGE, { strict: false }));
	const guard = context.get(AuthGuard, { strict: false });
	const limits = new ThrottlerStorageService();
	const throttle = createThrottle(limits);
	for (const route of await httpRoutes(context)) {
		const admit: RequestHandler = async (req, _res, next) => {
			await guard.admit(route, req);
			next();
		};
		const chain = [
			admit,
			...(route.throttle ? [throttle(route.throttle)] : []),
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

	const host = context.get(HttpServerHost, { strict: false });
	host.server.on("request", app);
	host.server.once("close", () => limits.onApplicationShutdown());
	return app;
}
