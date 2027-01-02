// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Context, Effect, Layer } from "effect";
import { type DatabaseError, databaseErrorOf } from "./errors.js";
import { DatabaseClients } from "./internal/clients.js";
import {
	type Clients,
	Failure,
	runRead,
	runTransaction,
} from "./internal/work.js";
import type { Read, Write } from "./work.js";

type Settled<A> = { readonly value: A } | { readonly error: unknown };
/** The run's outcome as a value: a refusal thrown before it starts is an outcome too. */
const settled = <A>(run: () => Promise<A>): Promise<Settled<A>> => {
	try {
		return run().then(
			(value) => ({ value }),
			(error: unknown) => ({ error }),
		);
	} catch (error) {
		return Promise.resolve({ error });
	}
};

/** The work's own failure, the database's refusal, or a defect: a broken query is not an error to handle. */
const raise = <E>(error: unknown): Effect.Effect<never, E | DatabaseError> => {
	if (error instanceof Failure) return Effect.fail(error.error as E);
	const refused = databaseErrorOf(error);
	return refused ? Effect.fail(refused) : Effect.die(error);
};

function make(clients: Clients): Database["Service"] {
	const read = Effect.fn("Database.read")(function* <A, E>(work: Read<A, E>) {
		const outcome = yield* Effect.promise(() =>
			settled(() => runRead(clients, work)),
		);
		if ("error" in outcome) return yield* raise<E>(outcome.error);
		return outcome.value;
	});

	const transaction = Effect.fn("Database.transaction")(function* <A, E>(
		work: Write<A, E>,
	) {
		// A transaction that has started ends on its own: an interrupt waits to learn how.
		const outcome = yield* Effect.uninterruptible(
			Effect.promise(() => settled(() => runTransaction(clients, work))),
		);
		if ("error" in outcome) return yield* raise<E>(outcome.error);
		// The after-commit actions run whether or not the caller is still here to wait for them.
		yield* Effect.promise(() => outcome.value.settled);
		return outcome.value.value;
	});

	return Database.of({ read, transaction });
}

/**
 * The one door to the database. A store says what to run; only this runs it.
 * docs/operations/backend.md, "Stores and transactions".
 */
export class Database extends Context.Service<
	Database,
	{
		/**
		 * Runs a read on a read connection: it never waits for a write, and sees every commit before
		 * it. Several statements read one state of the database.
		 */
		readonly read: <A, E>(
			work: Read<A, E>,
		) => Effect.Effect<A, E | DatabaseError>;
		/**
		 * Runs the work as one transaction on the writing connection: all of it commits or none of it.
		 * Live updates and after-commit actions follow the commit; a rollback sends and runs none.
		 */
		readonly transaction: <A, E>(
			work: Write<A, E>,
		) => Effect.Effect<A, E | DatabaseError>;
	}
>()("prismalens/store/Database") {
	/** `Database` over whichever clients it is given. */
	static readonly layerWithoutClients = Layer.effect(
		Database,
		Effect.map(DatabaseClients, make),
	);

	static readonly layer = Database.layerWithoutClients.pipe(
		Layer.provide(DatabaseClients.layer),
	);

	/**
	 * The store's only stand-in: the real `Database` on a real SQLite file of its own, migrated,
	 * in a temp folder. Nothing of a store is faked; a test seeds and reads through stores.
	 */
	static readonly layerTest = Database.layerWithoutClients.pipe(
		Layer.provideMerge(DatabaseClients.layerTest()),
	);
}
