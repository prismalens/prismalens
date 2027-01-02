// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The store for code that is still Promise code. A caller converted to an Effect service uses
 * `Database` instead, and each function here is deleted with its last caller
 * (docs/operations/backend.md, "Stores and transactions").
 */
import { Effect } from "effect";
import { Logger } from "../host/logger/index.js";
import { runtimeClients } from "./internal/clients.js";
import { Failure, runRead, runTransaction } from "./internal/work.js";
import type { Read, Write } from "./work.js";

const logger = new Logger({ context: "Store" });

/** Rejects with the work's own error, or with what Prisma threw, exactly as code on Prisma saw it. */
const thrown = (error: unknown): never => {
	throw error instanceof Failure ? error.error : error;
};

export const fromStore = {
	/** `Database.read` as a promise. */
	read: <A, E>(work: Read<A, E>): Promise<A> =>
		runRead(runtimeClients, work).catch(thrown),

	/** `Database.transaction` as a promise. */
	transaction: async <A, E>(work: Write<A, E>): Promise<A> => {
		const { value, after } = await runTransaction(runtimeClients, work).catch(
			thrown,
		);
		for (const action of after)
			await Effect.runPromise(action).catch((error: unknown) =>
				logger.error("An after-commit action failed", error),
			);
		return value;
	},
};
