// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What the server answers outside a controller's own handler, over the wire, with no database. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type INestApplicationContext, Injectable } from "@nestjs/common";
import { ModulesContainer } from "@nestjs/core";
import { type HTTPMethod, os } from "@orpc/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "../../host/access/auth.guard.js";
import { Public } from "../../host/access/public.decorator.js";
import { httpRoutes, serveHttp } from "./app.js";
import { Contract, Plain } from "./route.js";
import { FIRST_PAGE, HttpServerHost } from "./server-host.js";
import { uuid } from "./uuid.js";

vi.setConfig({ testTimeout: 5_000 });

const PAGE = "<!doctype html><title>page</title>";

@Public()
@Injectable()
class ProbeController {
	@Plain("GET", "/health", undefined, { root: true })
	health() {
		return { status: "ok" };
	}

	@Plain("GET", "/things/:id", (req) => [uuid(req.params.id)])
	thing(id: string) {
		return { id };
	}
}

async function serve(site: string, ...more: object[]) {
	vi.stubEnv("PRISMALENS_STATIC_DIR", site);
	const host = new HttpServerHost();
	const controllers = new Map([new ProbeController(), ...more].map((instance, i) => [i, { instance }]));
	const services = new Map<unknown, unknown>([
		[ModulesContainer, new Map([["m", { controllers }]])],
		[FIRST_PAGE, (_req: unknown, _res: unknown, next: () => void) => next()],
		[AuthGuard, new AuthGuard({} as never)],
		[HttpServerHost, host],
	]);
	await serveHttp({ get: (token: unknown) => services.get(token) } as unknown as INestApplicationContext);
	await new Promise<void>((done) => host.server.listen(0, "127.0.0.1", done));
	const { port } = host.server.address() as AddressInfo;
	return { host, url: `http://127.0.0.1:${port}` };
}

const answer = async (url: string, method = "GET") => {
	const res = await fetch(url, { method });
	const text = await res.text();
	const json = res.headers.get("content-type")?.startsWith("application/json");
	return { status: res.status, body: json ? JSON.parse(text) : text };
};

let site: string;
let bare: Awaited<ReturnType<typeof serve>>;
let paged: Awaited<ReturnType<typeof serve>>;

beforeAll(async () => {
	site = mkdtempSync(join(tmpdir(), "pl-http-app-"));
	writeFileSync(join(site, "index.html"), PAGE);
	bare = await serve(join(site, "none"));
	paged = await serve(site);
});

afterAll(async () => {
	vi.unstubAllEnvs();
	await Promise.all([bare?.host.close(), paged?.host.close()]);
	rmSync(site, { recursive: true, force: true });
});

describe("the server's answers outside a handler", () => {
	it("answers a path that can't be decoded with a 400", async () => {
		expect(await answer(`${bare.url}/api/things/%FF`)).toEqual({
			status: 400,
			body: {
				message: "Failed to decode param '%FF'",
				error: "Bad Request",
				statusCode: 400,
			},
		});
	});

	it("takes only an id in a UUID version's shape", async () => {
		const id = "7f3b1c2a-9d4e-4f60-8a1b-2c3d4e5f6071";
		expect(await answer(`${bare.url}/api/things/${id}`)).toEqual({ status: 200, body: { id } });
		expect((await answer(`${bare.url}/api/things/7f3b1c2a-9d4e-0f60-8a1b-2c3d4e5f6071`)).status).toBe(400);
	});

	it("names an unknown path under /api in JSON, and leaves any other to Express", async () => {
		expect(await answer(`${bare.url}/api/none`)).toEqual({
			status: 404,
			body: { message: "Cannot GET /api/none", error: "Not Found", statusCode: 404 },
		});
		expect((await answer(`${bare.url}/health`, "POST")).body).toEqual({
			message: "Cannot POST /health",
			error: "Not Found",
			statusCode: 404,
		});
		const other = await answer(`${bare.url}/none`);
		expect(other.status).toBe(404);
		expect(other.body).toContain("<pre>Cannot GET /none</pre>");
	});

	it("serves the page for a path under /health, and never for /health or /api", async () => {
		expect(await answer(`${paged.url}/health/ready`)).toEqual({ status: 200, body: PAGE });
		expect(await answer(`${paged.url}/health`)).toEqual({ status: 200, body: { status: "ok" } });
		expect((await answer(`${paged.url}/api/none`)).status).toBe(404);
	});
});

describe("two routes that meet at startup", () => {
	/** A controller named `name` whose `run` serves one contract route. */
	const contract = (name: string, method: HTTPMethod, path: `/${string}`) => {
		const controller = {
			[name]: class {
				run() {
					return os.route({ method, path }).handler(() => name);
				}
			},
		}[name] as new () => { run(): unknown };
		const run = Object.getOwnPropertyDescriptor(controller.prototype, "run") as PropertyDescriptor;
		Contract()(controller.prototype, "run", run);
		return new controller();
	};
	const routesFor = async (...instances: object[]) => {
		const controllers = new Map(instances.map((instance, i) => [i, { instance }]));
		const modules = new Map([["m", { controllers }]]);
		const routes = await httpRoutes({ get: () => modules } as unknown as INestApplicationContext);
		return routes.map((r) => `${r.name} ${r.method} ${r.path}`);
	};

	it("refuses one method and path declared twice, in any letter case, and names every pair", async () => {
		await expect(
			routesFor(
				contract("First", "POST", "/things/{id}"),
				contract("Second", "POST", "/Things/{id}"),
				contract("Third", "GET", "/api-list"),
				contract("Fourth", "GET", "/api-list/"),
			),
		).rejects.toThrow(
			new Error(
				[
					"Conflicting HTTP routes detected:",
					"  - Duplicate route: GET /api/api-list is registered by both Third.run and Fourth.run.",
					"  - Duplicate route: POST /api/things/:id is registered by both First.run and Second.run.",
				].join("\n"),
			),
		);
	});

	it("keeps the server from starting when a plain route repeats a contract's", async () => {
		await expect(serve(join(site, "none"), contract("Again", "GET", "/things/{id}"))).rejects.toThrow(
			"Duplicate route: GET /api/things/:id is registered by both ProbeController.thing and Again.run.",
		);
	});

	it("takes one path under two methods", async () => {
		expect(
			await routesFor(contract("Read", "GET", "/things"), contract("Write", "POST", "/things")),
		).toEqual(["Read.run GET /things", "Write.run POST /things"]);
	});

	it("takes a route that only shadows another: a literal beside a parameter, or a second parameter name", async () => {
		expect(
			await routesFor(
				contract("ById", "GET", "/things/{id}"),
				contract("ByName", "GET", "/things/{name}"),
				contract("Feed", "GET", "/things/feed"),
			),
		).toEqual([
			"Feed.run GET /things/feed",
			"ById.run GET /things/:id",
			"ByName.run GET /things/:name",
		]);
	});

	it("takes a root route and a route of the same path under the API's prefix", async () => {
		expect(await routesFor(new ProbeController(), contract("Health", "GET", "/health"))).toEqual([
			"ProbeController.health GET /health",
			"Health.run GET /health",
			"ProbeController.thing GET /things/:id",
		]);
	});
});
