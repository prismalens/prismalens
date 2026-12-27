// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Every route the server registered declares the access it needs: a writing route without a level is
 * named here and refused by the guard, and no handler asks for more than its route declares.
 */
import { ACCESS_SCOPE, createPairingLink, OPERATE_SCOPE, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import { previews } from "@prismalens/wire/config/previews";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HandlerRoute } from "../../src/host/access/route-access.js";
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
	routes = await httpRoutes((pl as unknown as { app: Parameters<typeof httpRoutes>[0] }).app);
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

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
		// An all-methods route is registered once per method; the gateway's is public and checks its own token.
		const every = routes.filter((r) => r.method === "ALL");
		const walked = routes
			.filter((r) => r.method !== "GET" && r.method !== "ALL")
			.map((r) => `${r.method} ${r.path}`);

		expect(walked).toContain("POST /threads/:id/pin");
		expect(every.map((r) => [r.path, r.open])).toEqual([["/mcp/runs/:runId", true]]);
		expect(registered.filter((r) => !walked.includes(r) && !every.some((e) => r.endsWith(` ${e.path}`)))).toEqual([]);
		expect(walked.filter((r) => !registered.includes(r))).toEqual([]);
	});

	it("is on every route that is not a GET, or the route is named here", () => {
		expect(undeclared(routes)).toEqual([]);
	});

	it("names a writing route that declares none, and the guard refuses it to every device", async () => {
		const { oc } = await import("@orpc/contract");
		const { implement } = await import("@orpc/server");
		const { Contract } = await import("../../src/transport/http/route.js");
		const { routesOf } = await import("../../src/transport/http/app.js");
		const post = (path: `/${string}`, level?: "operate") => {
			const route = oc.route({ method: "POST", path });
			return implement(level ? route.meta({ access: level } as never) : route).handler(() => {});
		};
		class LaterController {
			change() {
				return post("/later/change");
			}
			rename() {
				return post("/later/rename", "operate");
			}
		}
		for (const name of ["change", "rename"] as const)
			Contract()(LaterController.prototype, name, Object.getOwnPropertyDescriptor(LaterController.prototype, name) as PropertyDescriptor);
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
				(e: { getStatus(): number; getResponse(): { message: string } }) => `${e.getStatus()} ${e.getResponse().message}`,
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

	it("refuses a view-and-answer device FORBIDDEN on every route above its level, by request", async () => {
		const db = await pl.prisma();
		// A route of a preview that is off answers 404 before its level is looked at.
		const { previewKey } = await import("../../src/host/previews/preview-state.js");
		for (const { id } of previews.list()) {
			const row = { value: "true", type: "boolean", category: "previews" };
			await db.setting.upsert({ where: { key: previewKey(id) }, create: { key: previewKey(id), ...row }, update: row });
		}
		const link = await createPairingLink(prismaPairingStore(db), {
			label: "tablet",
			scopes: [READ_SCOPE],
		});
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url },
			body: JSON.stringify({ token: link.token, name: "tablet" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";
		const above = routes.filter((r) => !r.open && (r.access === "operate" || r.access === "owner"));
		const got: string[] = [];
		for (const r of above) {
			const path = r.path.replace(/:\w+/g, "00000000-0000-4000-8000-000000000000");
			const res = await fetch(`${pl.url}/api${path}`, { method: r.method, headers: { origin: pl.url, cookie } });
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
