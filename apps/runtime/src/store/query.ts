// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The ways a statement is written. Only a `*.store.ts` file imports this module, so a
 * database query is built nowhere else (docs/operations/backend.md, "Stores and transactions").
 */
import { Prisma } from "./generated/client.js";
import {
	make,
	type RawWriteClient,
	type ReadClient,
	type WriteClient,
} from "./internal/work.js";
import type { Read, Write } from "./work.js";

/**
 * One statement that reads. `run` makes one Prisma call and returns it as it is: an `async`
 * function or a `.then` is not a `PrismaPromise`, and a second call or a relation read off the
 * first is refused when it runs.
 */
export const read = <A>(
	run: (db: ReadClient) => Prisma.PrismaPromise<A>,
): Read<A> => make({ kind: "statement", writes: false, run });

/** One statement that writes. It runs on the writing connection, alone or inside a transaction. */
export const write = <A>(
	run: (db: WriteClient) => Prisma.PrismaPromise<A>,
): Write<A> => make({ kind: "statement", writes: true, run });

/**
 * One raw statement that writes many rows of `model`, for what Prisma's operations cannot say.
 * Raw SQL shows no one what it changed, so `model` is what the live update is sent for.
 */
export const writeMany = (
	model: Prisma.ModelName,
	run: (db: RawWriteClient) => Prisma.PrismaPromise<number>,
): Write<number> =>
	make({ kind: "statement", writes: true, changes: model, run });

/** Pieces of raw SQL for `$queryRaw` and `writeMany`: a fragment with its values bound, and a list of them. */
export const sql = Prisma.sql;
export const join = Prisma.join;
