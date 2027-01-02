// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Putting database work together. A store returns `Read` and `Write` values; a service joins
 * them with `gen` and hands the result to `Database`, which is the only thing that runs it.
 */
import type { Effect } from "effect/Effect";
import type { ConstraintKind } from "./errors.js";
import {
	isOneStatement,
	type Mode,
	make,
	StatementRefused,
	type Work,
} from "./internal/work.js";

export {
	NestedDatabaseCall,
	NotDatabaseWork,
	StatementRefused,
} from "./internal/work.js";

/** Work that only reads: `Database.read` runs it on a read connection, and a transaction may hold it. */
export type Read<A, E = never> = Work<A, E, "read">;
/** Work that may write: it runs only as a transaction, its own or the one it is joined into. */
export type Write<A, E = never> = Work<A, E, Mode>;

type ValueOf<W> = W extends Work<infer A, unknown> ? A : never;
type ErrorOf<W> = W extends Work<unknown, infer E> ? E : never;
type ModeOf<W> = W extends Work<unknown, unknown, infer M> ? M : never;

type Waits =
	| PromiseLike<unknown>
	| Effect<unknown, unknown, unknown>
	| Work<unknown, unknown>;
/** `A`, unless any of it is a promise, an Effect or work: waiting for one would hold the transaction open. */
type Plain<A> = A & ([Extract<A, Waits>] extends [never] ? unknown : never);

/**
 * Several pieces of work as one, in order, with plain code between them. Inside, `yield*` takes
 * only database work and the body returns a plain value: an Effect, a promise or an `async`
 * function is a type error. A failed `yield*` throws where it stands, as a failed `await` does.
 * The result is a `Read` when every piece is one.
 */
export const gen = <W extends Work<unknown, unknown>, A>(
	body: () => Generator<W, Plain<A>, never>,
): Work<A, ErrorOf<W>, ModeOf<W>> =>
	make({
		kind: "gen",
		body: body as () => Generator<Work<unknown, unknown>, unknown, never>,
	});

/** Work that does nothing and has this value. */
export const succeed = <A>(value: Plain<A>): Read<A> =>
	make({ kind: "succeed", value });

/** Ends the work with `error`: the transaction it is in rolls back and the caller gets `error`. */
export const fail = <E>(error: E): Read<never, E> =>
	make({ kind: "fail", error });

/** The work's value, changed by a plain function that waits for nothing. */
export const map =
	<W extends Work<unknown, unknown>, B>(f: (value: ValueOf<W>) => Plain<B>) =>
	(work: W): Work<B, ErrorOf<W>, ModeOf<W>> =>
		make({ kind: "map", work, f });

/** The work, with its value dropped. Unlike `map` it runs no code, so one statement under it still needs no BEGIN. */
export const asVoid = <W extends Work<unknown, unknown>>(
	work: W,
): Work<void, ErrorOf<W>, ModeOf<W>> => make({ kind: "asVoid", work });

/**
 * Names what it means when one statement breaks a constraint of the schema: the work fails with
 * `error()` instead. `fields` are the constraint's columns, for a table that has two of the kind.
 * A constraint left unnamed is a defect.
 */
export const whenViolated =
	<E2>(
		constraint: ConstraintKind,
		error: () => E2,
		fields?: ReadonlyArray<string>,
	) =>
	<W extends Work<unknown, unknown>>(
		work: W,
	): Work<ValueOf<W>, ErrorOf<W> | E2, ModeOf<W>> => {
		if (!isOneStatement(work))
			throw new StatementRefused(
				"whenViolated names the constraint of one statement",
			);
		return make({
			kind: "violated",
			work,
			constraint: { kind: constraint, ...(fields ? { fields } : {}) },
			error,
		});
	};

/** Lets the work's reads see a removed project's rows too: only removing and adding one back need them. */
export const withRemoved = <W extends Work<unknown, unknown>>(
	work: W,
): Work<ValueOf<W>, ErrorOf<W>, ModeOf<W>> =>
	make({ kind: "withRemoved", work });

/**
 * Registers `effect` to run once the transaction this work is in has committed. Actions run in
 * the order registered, one transaction's after another's in commit order; a rollback drops them.
 * It is for telling what is in memory (a cache, a listener): what must survive a crash is a row.
 */
export const afterCommit = (effect: Effect<void>): Write<void> =>
	make({ kind: "afterCommit", effect });
