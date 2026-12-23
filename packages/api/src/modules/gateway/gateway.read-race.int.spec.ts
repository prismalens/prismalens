// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Reading a linked thread that a message reopens while the read is under way, on a real database. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 36 ms; 3x, rounded up to the second, at least 5 s (#1154)

await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-race-")),
	);
	process.env.PRISMALENS_HOME = path.join(root, "d");
});

import { resultValue } from "@prismalens/integrations/harness";

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { GatewayService } = await import("./gateway.service.js");

const ANSWER = "The pool config caps at ten";

let prisma: InstanceType<typeof PrismaService>;
let caller: string;
let target: string;

beforeAll(async () => {
	const { resolveMigrationsDir, runMigrations } = await import(
		"@prismalens/database/migrator"
	);
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	prisma = new PrismaService();
	await prisma.$connect();
}, 60_000);

afterAll(async () => {
	await prisma.$disconnect();
});

/** A running thread and the finished chat it started, with the chat's answer stored. */
beforeEach(async () => {
	const data = { kind: "chat", harness: "claude-code" };
	caller = (
		await prisma.investigation.create({ data: { ...data, status: "running" } })
	).id;
	target = (
		await prisma.investigation.create({
			data: { ...data, status: "completed", parentId: caller },
		})
	).id;
	await prisma.investigationEvent.create({
		data: {
			investigationId: target,
			seq: 0,
			branchId: "run",
			event: JSON.stringify({
				kind: "agent_step",
				runId: target,
				branchId: "run",
				path: [],
				seq: 0,
				text: ANSWER,
				toolCalls: [],
			}),
		},
	});
});

/**
 * `client`, except that the first read to return the target's row is followed at once
 * by the row turning `running`, as when a message wakes the thread.
 */
function reopening<T extends object>(client: T, seen: string[]): T {
	return new Proxy(client, {
		get(real, key) {
			const value = Reflect.get(real, key, real) as unknown;
			if (key === "$transaction")
				return (work: (tx: object) => unknown, options?: object) =>
					(value as (w: unknown, o?: object) => unknown)(
						(tx: object) => work(reopening(tx, seen)),
						options,
					);
			if (key !== "investigation")
				return typeof value === "function" ? value.bind(real) : value;
			const rows = value as typeof prisma.investigation;
			return new Proxy(rows, {
				get(delegate, method) {
					const run = Reflect.get(delegate, method) as (
						args: unknown,
					) => Promise<unknown>;
					if (!String(method).startsWith("find")) return run;
					return async (args: unknown) => {
						const result = await run(args);
						const row = [result]
							.flat()
							.find((r) => (r as { id?: string } | null)?.id === target);
						if (row && !seen.length) {
							seen.push((row as { status: string }).status);
							await rows.update({
								where: { id: target },
								data: { status: "running" },
							});
						}
						return result;
					};
				},
			});
		},
	});
}

function gateway(db: unknown): InstanceType<typeof GatewayService> {
	const http = {
		httpAdapter: {
			getHttpServer: () => ({
				address: () => ({ address: "::", family: "IPv6", port: 3001 }),
			}),
		},
	};
	return new GatewayService(db as never, http as never);
}

/** The caller's `pl_thread_read` of the target, over the gateway's own endpoint. */
async function read(g: InstanceType<typeof GatewayService>) {
	const entry = await g.lease(caller, "prismalens-abcdefgh23");
	const res = await g.serve(
		caller,
		new Request(`http://gateway/api/mcp/runs/${caller}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${entry?.token}`,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "pl_thread_read", arguments: { threadId: target } },
			}),
		}),
	);
	const text = await res.text();
	const data = text.startsWith("{")
		? text
		: (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}");
	const { result } = JSON.parse(data) as {
		result: { isError?: boolean; content: { text: string }[] };
	};
	return {
		isError: !!result.isError,
		value: resultValue(result.content[0]?.text ?? "null") as {
			id?: string;
			status?: string;
			answer?: { text: string } | null;
			message?: string;
		},
	};
}

const statusNow = async () =>
	(await prisma.investigation.findUniqueOrThrow({ where: { id: target } }))
		.status;

describe("reading a linked thread that is reopened during the read", () => {
	it("reads the finished thread with its answer when nothing reopens it", async () => {
		const out = await read(gateway(prisma));
		expect(out.isError).toBe(false);
		expect(out.value).toMatchObject({
			id: target,
			status: "completed",
			answer: { text: ANSWER },
		});
	});

	it("canRead stays true", async () => {
		const seen: string[] = [];

		const allowed = await gateway(reopening(prisma, seen)).canRead(
			caller,
			target,
		);

		expect(seen).toEqual(["completed"]);
		expect(await statusNow()).toBe("running");
		expect(allowed).toBe(true);
	});

	it("pl_thread_read returns the thread, completed with its answer or running with none", async () => {
		const seen: string[] = [];

		const out = await read(gateway(reopening(prisma, seen)));

		expect(seen).toEqual(["completed"]);
		expect(await statusNow()).toBe("running");
		expect(out).toMatchObject({ isError: false, value: { id: target } });
		expect([
			{ status: "completed", answer: ANSWER },
			{ status: "running", answer: undefined },
		]).toContainEqual({
			status: out.value.status,
			answer: out.value.answer?.text,
		});
	});
});
