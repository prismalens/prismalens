// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { fromStore } from "./bridge.js";
import { resolveMigrationsDir, runMigrations } from "./migrator/index.js";
import { PrismaService } from "./prisma/prisma.service.js";
import { read, write } from "./query.js";
import * as Work from "./work.js";

vi.setConfig({ testTimeout: 20_000 });

const prisma = new PrismaService();
beforeAll(async () => {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
}, 120_000);
afterAll(() => prisma.$disconnect());

const add = (title: string) =>
	write((db) => db.thread.create({ data: { status: "running", harness: "opencode", title } })).pipe(Work.asVoid);
const count = read((db) => db.thread.count());
/** The titles stored that start with `mark`, in order. */
const titled = async (mark: string) =>
	(await prisma.thread.findMany({ where: { title: { startsWith: mark } }, orderBy: { title: "asc" } })).map(
		(row) => row.title,
	);
/** What running `call` threw or rejected with, or "ran". */
async function refusal(call: () => Promise<unknown>): Promise<unknown> {
	try {
		await call();
		return "ran";
	} catch (error) {
		return error;
	}
}

it("refuses at once, by name, a store call made from inside database work, and rolls that work back", async () => {
	const mark = randomUUID();
	// Its promise as the result would not compile: the call is the most that can be written.
	const outer = Work.gen(function* () {
		yield* add(`${mark} outer`);
		yield* add(`${mark} second`).pipe(
			Work.map(() => {
				void fromStore.read(count);
			}),
		);
	});

	const refused = await refusal(() => fromStore.transaction(outer));

	expect(refused).toMatchObject({
		name: "NestedDatabaseCall",
		message: "Database work was started from inside database work",
	});
	expect(await titled(mark)).toEqual([]);
});

it("refuses at once, by name, a store call made inside an open Prisma transaction, whose own writes still commit", async () => {
	const mark = randomUUID();
	let reading: unknown;
	let writing: unknown;

	await prisma.$transaction(async (tx) => {
		await tx.thread.create({ data: { status: "running", harness: "opencode", title: `${mark} its own` } });
		reading = await refusal(() => fromStore.read(count));
		writing = await refusal(() => fromStore.transaction(add(`${mark} nested`)));
	});

	const named = { name: "NestedDatabaseCall", message: "Database work was started from inside an open transaction" };
	expect([reading, writing]).toMatchObject([named, named]);
	expect(await titled(mark)).toEqual([`${mark} its own`]);
});

it("takes a store call that work started in a Prisma transaction makes once that transaction has ended", async () => {
	const mark = randomUUID();
	let ended = () => {};
	let later: Promise<unknown> = Promise.resolve();

	await prisma.$transaction(async (tx) => {
		await tx.thread.count();
		later = new Promise<void>((resolve) => {
			ended = resolve;
		}).then(() => fromStore.transaction(add(`${mark} afterwards`)));
	});
	ended();
	await later;

	expect(await titled(mark)).toEqual([`${mark} afterwards`]);
});
