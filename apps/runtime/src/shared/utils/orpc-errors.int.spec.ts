// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { inspect } from "node:util";
import {
	Controller,
	HttpException,
	type INestApplication,
	Module,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Implement, ORPCModule } from "@orpc/nest";
import { implement, ORPCError, onError, os } from "@orpc/server";
import { experimental_RethrowHandlerPlugin as RethrowHandlerPlugin } from "@orpc/server/plugins";
import { Logger } from "../../host/logger/index.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { logOrpcError, orpcErrorLine } from "./orpc-errors.js";

vi.setConfig({ testTimeout: 5_000 }); // boots one small Nest app; 3x its slowest test is under the 5 s floor (#1154)

const SECRET = "sk-live-9f8e7d6c5b4a-hunter2";

const get = <T extends z.ZodType>(path: `/${string}`, output: T) =>
	os
		.route({ method: "GET", path })
		.input(z.object({ id: z.string() }))
		.output(output);

const contract = {
	things: get(
		"/threads/{id}/things",
		z.object({ things: z.array(z.object({ title: z.string().max(3) })) }),
	),
	record: get(
		"/records/{id}",
		z.object({
			title: z.string(),
			byKey: z.record(z.string(), z.number()),
			meta: z.strictObject({}),
		}),
	),
	root: get("/root/{id}", z.array(z.string())),
	many: get(
		"/many/{id}",
		z.object({
			a: z.number(),
			b: z.number(),
			c: z.number(),
			d: z.number(),
			e: z.number(),
			f: z.number(),
			g: z.number(),
		}),
	),
	union: get(
		"/union/{id}",
		z.object({
			item: z.union([
				z.object({ count: z.number() }),
				z.object({ count: z.boolean() }),
			]),
		}),
	),
	custom: get(
		"/custom/{id}",
		z.object({
			note: z.string().superRefine((value, ctx) => {
				ctx.addIssue({ code: "custom", message: `refused ${value}` });
			}),
		}),
	),
	crash: get("/crash/{id}", z.string()),
	gateway: get("/gateway/{id}", z.string()),
	missing: get("/missing/{id}", z.string()),
	teapot: get("/teapot/{id}", z.string()),
};

/** What each route's handler answers; `never` casts let it break its own contract. */
const handlers: Record<keyof typeof contract, () => unknown> = {
	things: () => ({
		things: [{ title: "ok" }, { title: SECRET }, { title: `${SECRET}-2` }],
	}),
	record: () => ({
		title: "fine",
		// "title" is declared elsewhere in the schema, and is still a record key here.
		byKey: { [SECRET]: SECRET, title: SECRET },
		meta: { [SECRET]: SECRET },
	}),
	root: () => SECRET,
	many: () =>
		Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((k) => [k, SECRET])),
	union: () => ({ item: { count: SECRET } }),
	custom: () => ({ note: SECRET }),
	crash: () => {
		throw new Error("the disk is full");
	},
	gateway: () => {
		throw new ORPCError("BAD_GATEWAY", { message: "the code host is down" });
	},
	missing: () => {
		throw new ORPCError("NOT_FOUND", { message: "no such thread" });
	},
	teapot: () => {
		throw new HttpException("short and stout", 418);
	},
};

@Controller()
class RefusingController {}

for (const name of Object.keys(contract) as (keyof typeof contract)[]) {
	const method = function (this: RefusingController) {
		return implement(contract[name]).handler(() => handlers[name]() as never);
	};
	Object.defineProperty(RefusingController.prototype, name, {
		value: method,
		writable: true,
		configurable: true,
	});
	Implement(contract[name])(
		RefusingController.prototype,
		name,
		Object.getOwnPropertyDescriptor(RefusingController.prototype, name)!,
	);
}

/** The error and procedure the interceptor was last given, for `orpcErrorLine`. */
let lastRefusal: [Error, Parameters<typeof orpcErrorLine>[1]] | undefined;

@Module({
	imports: [
		ORPCModule.forRoot({
			interceptors: [
				onError((error, options) => {
					lastRefusal = [error as Error, options.procedure];
				}),
				onError(logOrpcError),
			],
			// No handler here reads the request the app puts on the context.
			context: {} as never,
			// As app.module.ts: Nest's filters answer what is not an ORPCError.
			plugins: [
				new RethrowHandlerPlugin({
					filter: (error) => !(error instanceof ORPCError),
				}),
			],
		}),
	],
	controllers: [RefusingController],
})
class RefusingModule {}

let app: INestApplication;
let url: string;
const logged: { level: string; context: string | undefined; args: unknown[] }[] = [];

beforeAll(async () => {
	app = await NestFactory.create(RefusingModule, { logger: false });
	app.setGlobalPrefix("api");
	await app.listen(0, "127.0.0.1");
	url = await app.getUrl();
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	logged.length = 0;
	lastRefusal = undefined;
	for (const level of ["debug", "info", "warn", "error"] as const)
		vi.spyOn(Logger.prototype, level).mockImplementation(function (
			this: Logger,
			...args: unknown[]
		) {
			logged.push({ level, context: this.getContext(), args });
		});
});

async function call(path: string): Promise<number> {
	const res = await fetch(`${url}/api${path}`);
	await res.text();
	return res.status;
}

/** The one record a refused answer logs: an "oRPC" error whose message is the line. */
function expectOneLine(line: string): void {
	expect(logged.map((r) => [r.level, r.context, r.args[0]])).toEqual([
		["error", "oRPC", line],
	]);
	expect(inspect(logged, { depth: Infinity, showHidden: true })).not.toContain(
		SECRET,
	);
}

describe("logOrpcError on an answer its contract refuses", () => {
	it("names the method, the path template and the failing field once, with [] for array indexes, and no value", async () => {
		expect(await call("/threads/abc-123/things?q=zzz")).toBe(500);

		const line =
			"oRPC Error: GET /threads/{id}/things: Output validation failed at things.[].title (too_big)";
		expectOneLine(line);
		expect(orpcErrorLine(...lastRefusal!)).toBe(line);
	});

	it("reads a key the schema does not declare as *, so neither a record key nor an unrecognized one is logged", async () => {
		expect(await call("/records/1")).toBe(500);

		expectOneLine(
			"oRPC Error: GET /records/{id}: Output validation failed at byKey.* (invalid_type), meta (unrecognized_keys)",
		);
	});

	it("reads the root itself as (root)", async () => {
		expect(await call("/root/1")).toBe(500);

		expectOneLine(
			"oRPC Error: GET /root/{id}: Output validation failed at (root) (invalid_type)",
		);
	});

	it("names at most 5 fields, joined by a comma, then how many more", async () => {
		expect(await call("/many/1")).toBe(500);

		expectOneLine(
			"oRPC Error: GET /many/{id}: Output validation failed at a (invalid_type), b (invalid_type), c (invalid_type), d (invalid_type), e (invalid_type) and 2 more",
		);
	});

	it("names the fields inside a plain union's options as well as the union", async () => {
		expect(await call("/union/1")).toBe(500);

		expectOneLine(
			"oRPC Error: GET /union/{id}: Output validation failed at item (invalid_union), item.count (invalid_type)",
		);
	});

	it("leaves out the zod message, which may quote the value", async () => {
		expect(await call("/custom/1")).toBe(500);

		expectOneLine(
			"oRPC Error: GET /custom/{id}: Output validation failed at note (custom)",
		);
	});
});

describe("logOrpcError on other errors", () => {
	it.each([
		["/crash/1", 500, "oRPC Error: GET /crash/{id}: the disk is full"],
		["/gateway/1", 502, "oRPC Error: GET /gateway/{id}: the code host is down"],
	])("names the route and the message for %s, answered %i", async (path, status, line) => {
		expect(await call(path)).toBe(status);

		expectOneLine(line);
	});

	it.each([
		["/missing/1", 404],
		["/teapot/1", 418],
	])("logs nothing for %s, answered %i", async (path, status) => {
		expect(await call(path)).toBe(status);

		expect(lastRefusal).not.toBe(undefined);
		expect(logged).toEqual([]);
	});
});
