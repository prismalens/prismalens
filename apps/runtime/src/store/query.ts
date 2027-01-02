// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The two ways a statement is written. Only a `*.store.ts` file imports this module, so a
 * database query is built nowhere else (docs/operations/backend.md, "Stores and transactions").
 */
import type { Prisma } from "./generated/client.js";
import { make, type ReadClient, type WriteClient } from "./internal/work.js";
import type { Read, Write } from "./work.js";

/**
 * One statement that reads. `run` returns the Prisma call itself: an `async` function or a
 * `.then` is not a `PrismaPromise`, so nothing else can be done here.
 */
export const read = <A>(
	run: (db: ReadClient) => Prisma.PrismaPromise<A>,
): Read<A> => make({ kind: "statement", writes: false, run });

/** One statement that writes. It runs on the writing connection, alone or inside a transaction. */
export const write = <A>(
	run: (db: WriteClient) => Prisma.PrismaPromise<A>,
): Write<A> => make({ kind: "statement", writes: true, run });
