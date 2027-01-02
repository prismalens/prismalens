// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Putting database work together. A store returns `Read` and `Write` values; a service joins
 * them with `gen` and hands the result to `Database`, which is the only thing that runs it.
 */
import type { Effect } from "effect/Effect";
import type { ConstraintKind } from "./errors.js";
import { type Mode, make, type Work } from "./internal/work.js";

export { NotDatabaseWork } from "./internal/work.js";

/** Work that only reads: `Database.read` runs it on a read connection, and a transaction may hold it. */
export type Read<A, E = never> = Work<A, E, "read">;
/** Work that may write: it runs only as a transaction, its own or the one it is joined into. */
export type Write<A, E = never> = Work<A, E, Mode>;

type ValueOf<W> = W extends Work<infer A, unknown> ? A : never;
type ErrorOf<W> = W extends Work<unknown, infer E> ? E : never;
type ModeOf<W> = W extends Work<unknown, unknown, infer M> ? M : never;

/**
 * Several pieces of work as one, in order, with plain code between them. Inside, `yield*` takes
 * only database work: an Effect is a type error, so nothing slow can run while a transaction is open.
 * The result is a `Read` when every piece is one.
 */
export const gen = <W extends Work<unknown, unknown>, A>(
	body: () => Generator<W, A, never>,
): Work<A, ErrorOf<W>, ModeOf<W>> =>
	make({
		kind: "gen",
		body: body as () => Generator<Work<unknown, unknown>, unknown, never>,
	});

/** Work that does nothing and has this value. */
export const succeed = <A>(value: A): Read<A> =>
	make({ kind: "succeed", value });

/** Ends the work with `error`: the transaction it is in rolls back and the caller gets `error`. */
export const fail = <E>(error: E): Read<never, E> =>
	make({ kind: "fail", error });

/** The work's value, changed by a plain function. */
export const map =
	<W extends Work<unknown, unknown>, B>(f: (value: ValueOf<W>) => B) =>
	(work: W): Work<B, ErrorOf<W>, ModeOf<W>> =>
		make({ kind: "map", work, f });

/**
 * Names what it means when the work breaks a constraint of the schema: the work fails with
 * `error()` instead. A constraint left unnamed is a defect.
 */
export const whenViolated =
	<E2>(constraint: ConstraintKind, error: () => E2) =>
	<W extends Work<unknown, unknown>>(
		work: W,
	): Work<ValueOf<W>, ErrorOf<W> | E2, ModeOf<W>> =>
		make({ kind: "violated", work, constraint, error });

/** Lets the work's reads see a removed project's rows too: only removing and adding one back need them. */
export const withRemoved = <W extends Work<unknown, unknown>>(
	work: W,
): Work<ValueOf<W>, ErrorOf<W>, ModeOf<W>> =>
	make({ kind: "withRemoved", work });

/**
 * Registers `effect` to run once the transaction this work is in has committed, in the order
 * registered. A transaction that rolls back drops it. Its failures are its own to handle.
 */
export const afterCommit = (effect: Effect<void>): Write<void> =>
	make({ kind: "afterCommit", effect });
