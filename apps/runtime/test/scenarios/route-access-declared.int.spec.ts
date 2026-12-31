// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Every route the server registered declares the access it needs: a writing route without a level is
 * named here and refused by the guard, and no handler asks for more than its route declares.
 */
import { ACCESS_SCOPE, createPairingLink, OPERATE_SCOPE, OPERATOR_SCOPES, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import { previews } from "@prismalens/wire/config/previews";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { redeem } from "./support/device.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

type Registered = import("../../src/transport/http/app.js").HttpRoute;

const pl = new ScenarioApp();
let routes: Registered[] = [];
let access: typeof import("../../src/host/access/route-access.js");

const undeclared = (all: readonly Registered[]) =>
	all.filter((r) => !r.open && r.access === null).map((r) => `${r.name}: ${r.method} ${r.path}`);

/** Stands for any service or input: every property is another one, and a call ends the handler. */
const anything: unknown = new Proxy(() => {}, {
	get: (_, key) => (key === "then" || typeof key === "symbol" ? undefined : anything),
	apply: () => {
		throw new Error("the handler went past its access check");
	},
});

/** Handlers that refuse some inputs only, so their route keeps the level its other inputs need. */
const BY_INPUT = [
	// An agent's program and adapter are the owner's; which agent and model run is not.
	"SettingsController.harnesses_updateSettings (operate)",
	// A device tests its own notifications; the owner tests any device's.
	"PushController.handlers_sendTest (view)",
];

/** The routes whose handler refuses a device that holds just the declared level. */
async function askingForMore(all: readonly Registered[]): Promise<string[]> {
	const { unlazy } = await import("@orpc/server");
	const out: string[] = [];
	for (const r of all) {
		// No level is above the owner's, and an owner's handler may open a window on the host.
		if (r.open || !r.access || r.access === "owner") continue;
		const made = new (r.controller as new (...args: unknown[]) => Record<string, () => unknown>)(
			...Array.from({ length: 30 }, () => anything),
		);
		const request = {
			operator: { via: "device", device: { id: "device-1", scopes: access.scopesFor(r.access) } },
			headers: {},
			socket: {},
		};
		try {
			let found: unknown = await made[r.handler]?.();
			for (const key of r.keys) found = (found as Record<string, unknown>)[key];
			const { default: procedure } = await unlazy(found as never);
			await (procedure as { "~orpc": { handler: (o: unknown) => unknown } })["~orpc"].handler({
				input: anything,
				errors: anything,
				context: { request },
			});
		} catch (e) {
			if ((e as { code?: string }).code === "FORBIDDEN") out.push(`${r.name} (${r.access})`);
		}
	}
	return out;
}

beforeAll(async () => {
	await pl.boot();
	access = await import("../../src/host/access/route-access.js");
	const { httpRoutes } = await import("../../src/transport/http/app.js");
	routes = await httpRoutes(pl.running().controllers);
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

/** A route of a preview that is off answers 404 before its level is looked at. */
async function previewsOn(): Promise<void> {
	const db = await pl.prisma();
	const { previewKey } = await import("../../src/host/previews/preview-state.js");
	for (const { id } of previews.list()) {
		const row = { value: "true", type: "boolean", category: "previews" };
		await db.setting.upsert({ where: { key: previewKey(id) }, create: { key: previewKey(id), ...row }, update: row });
	}
}

describe("the access each route declares", () => {
	it("covers exactly the writing routes the server registered", async () => {
		const server = pl.express as unknown as { router: { stack: ServerLayer[] } };
		const registered = server.router.stack.flatMap(({ route }) =>
			route
				? Object.keys(route.methods)
						.filter((m) => m !== "get" && route.path.startsWith("/api/"))
						.map((m) => `${m.toUpperCase()} ${route.path.slice("/api".length)}`)
				: [],
		);
		// An all-methods route is registered once per method; the gateway's two are public and check their own
		// token, and a paired computer's holds each request to the level of the route it names.
		const every = routes.filter((r) => r.method === "ALL");
		const walked = routes
			.filter((r) => r.method !== "GET" && r.method !== "ALL")
			.map((r) => `${r.method} ${r.path}`);

		expect(walked).toContain("POST /threads/:id/pin");
		expect(every.map((r) => [r.path, r.open]).sort()).toEqual([
			["/hosts/:id/*path", false],
			["/mcp/runs/:runId", true],
			["/mcp/runs/:runId/servers/:name", true],
		]);
		expect(registered.filter((r) => !walked.includes(r) && !every.some((e) => r.endsWith(` ${e.path}`)))).toEqual([]);
		expect(walked.filter((r) => !registered.includes(r))).toEqual([]);
	});

	it("is on every route that is not a GET, or the route is named here", () => {
		expect(undeclared(routes)).toEqual([]);
	});

	it("names a writing route that declares none, and the guard refuses it to every device", async () => {
		const { oc } = await import("@orpc/contract");
		const { implement } = await import("@orpc/server");
		const { contract } = await import("../../src/transport/http/route.js");
		const { routesOf } = await import("../../src/transport/http/app.js");
		const post = (path: `/${string}`, level?: "operate") => {
			const route = oc.route({ method: "POST", path });
			return implement(level ? route.meta({ access: level } as never) : route).handler(() => {});
		};
		class LaterController {
			static readonly http = { routes: { change: contract, rename: contract } };
			change() {
				return post("/later/change");
			}
			rename() {
				return post("/later/rename", "operate");
			}
		}
		const later = await routesOf(new LaterController());

		expect(undeclared(later)).toEqual(["LaterController.change: POST /later/change"]);
		const { AuthGuard } = await import("../../src/host/access/auth.guard.js");
		const change = later.find((r) => r.handler === "change") as Registered;
		const refused = async (scopes: readonly string[]) => {
			const guard = new AuthGuard(
				{ resolveWithReason: async () => ({ operator: { via: "device", device: { id: "device-1", scopes } } }) } as never,
			);
			return guard.admit(change, {} as never).then(
				() => "allowed",
				(e: { status: number; body: { message: string } }) => `${e.status} ${e.body.message}`,
			);
		};
		expect([
			await refused([READ_SCOPE]),
			await refused([READ_SCOPE, OPERATE_SCOPE]),
			await refused([READ_SCOPE, OPERATE_SCOPE, ACCESS_SCOPE]),
		]).toEqual(Array(3).fill(`403 ${access.NO_LEVEL}`));
		const rename = later.find((r) => r.handler === "rename") as Registered;
		expect(access.refusalOf(rename, access.scopesFor("operate"))).toBeNull();
	});

	it("is never weaker than the check inside the handler", async () => {
		expect(await askingForMore(routes)).toEqual(BY_INPUT);
	});

	it("is named when a handler asks for more than its route declares", async () => {
		const start = routes.filter((r) => r.name === "ThreadsController.routes_start");

		expect(await askingForMore(start.map((r) => ({ ...r, access: "view" as const })))).toEqual([
			"ThreadsController.routes_start (view)",
		]);
	});

	it("takes the device's key on every level above view, and never to give a key", () => {
		const signedIn = routes.filter((r) => !r.open);
		const keyless = signedIn.filter((r) => !r.needsKey && r.access !== "view");

		expect(signedIn.filter((r) => r.needsKey && r.access === "view")).toEqual([]);
		expect(keyless.map((r) => `${r.method} ${r.path} (${r.access})`)).toEqual(["POST /terminal/key (owner)"]);
	});

	it("refuses the owner's own device without its key on every route that takes one, by request", async () => {
		await previewsOn();
		const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "desk", scopes: OPERATOR_SCOPES });
		const { cookie } = await redeem(pl.url, link.token, "desk");
		const keyed = routes.filter((r) => !r.open && r.needsKey);
		const got: string[] = [];
		for (const r of keyed) {
			const path = r.path.replace(/:\w+/g, "00000000-0000-4000-8000-000000000000");
			const res = await fetch(`${pl.url}/api${path}`, { method: r.method, headers: { origin: pl.url, cookie } });
			const body = (await res.json()) as { code?: string; data?: { reason?: string } };
			got.push(`${r.name} ${res.status} ${body.code} ${body.data?.reason}`);
		}

		expect(keyed.map((r) => r.name)).toContain("ThreadsController.routes_start");
		expect(got).toEqual(keyed.map((r) => `${r.name} 403 FORBIDDEN device-key`));
	});

	it("refuses a view-and-answer device FORBIDDEN on every route above its level, by request", async () => {
		await previewsOn();
		const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
			label: "tablet",
			scopes: [READ_SCOPE],
		});
		const device = await redeem(pl.url, link.token, "tablet");
		const above = routes.filter((r) => !r.open && (r.access === "operate" || r.access === "owner"));
		const got: string[] = [];
		for (const r of above) {
			const path = r.path.replace(/:\w+/g, "00000000-0000-4000-8000-000000000000");
			const res = await fetch(`${pl.url}/api${path}`, { method: r.method, headers: { origin: pl.url, ...device } });
			const body = (await res.json()) as { code?: string; message?: string };
			got.push(`${r.name} ${res.status} ${body.code} ${body.message}`);
		}

		expect(above.map((r) => r.name)).toContain("ThreadsController.routes_pin");
		expect(got).toEqual(above.map((r) => `${r.name} 403 FORBIDDEN ${r.refusal}`));
	});
});

interface ServerLayer {
	route?: { path: string; methods: Record<string, boolean> };
}
