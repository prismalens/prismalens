// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { type Pipeable, pipeArguments } from "effect/Pipeable";
import { type Constraint, constraintOf } from "../errors.js";
import type { Prisma, PrismaClient } from "../generated/client.js";
import { LIST_READS, READ_OPERATIONS, SHOWN } from "../shown.js";

/** `read`: only reads, so it may run on a read connection. `write`: needs the writing one. */
export type Mode = "read" | "write";

const operation: unique symbol = Symbol("prismalens/store/Work");

/**
 * Database work: a value that says what to run, and runs only when `Database` is handed it.
 * It is not an Effect, so nothing but database work can be put inside a transaction.
 */
export interface Work<out A, out E = never, out M extends Mode = Mode>
	extends Pipeable {
	readonly [operation]: Operation;
	/** Type-level only. */
	readonly types?: { readonly value: A; readonly error: E; readonly mode: M };
	[Symbol.iterator](): WorkIterator<Work<A, E, M>, A>;
}

/** What `yield*` walks: it hands the work to `gen` once and comes back with its value. */
export interface WorkIterator<W, A> {
	next(...args: ReadonlyArray<unknown>): IteratorResult<W, A>;
}

/** What a model's delegate lets a read do. */
type ReadOperation =
	| "findMany"
	| "findFirst"
	| "findFirstOrThrow"
	| "findUnique"
	| "findUniqueOrThrow"
	| "count"
	| "aggregate"
	| "groupBy";
type Models = {
	[K in keyof Prisma.TransactionClient as K extends `$${string}`
		? never
		: K]: Prisma.TransactionClient[K];
};
/** The client a read is written against: each model's reads, and raw SQL that reads. */
export type ReadClient = {
	readonly [K in keyof Models]: Pick<
		Models[K],
		Extract<ReadOperation, keyof Models[K]>
	>;
} & Pick<Prisma.TransactionClient, "$queryRaw">;
/** The client a write is written against: every operation of every model, and no raw SQL. */
export type WriteClient = Models;
/** The client a raw write is written against. */
export type RawWriteClient = Pick<Prisma.TransactionClient, "$executeRaw">;

type AnyClient = Record<string, unknown>;
/** A write as the live change stream reads it. */
export type NotedWrite = [
	model: string,
	operation: string,
	args: unknown,
	result: unknown,
];

type Operation =
	| {
			readonly kind: "statement";
			readonly writes: boolean;
			/** The model a raw write changes rows of. */
			readonly changes?: string;
			readonly run: (db: never) => PromiseLike<unknown>;
	  }
	| {
			readonly kind: "gen";
			readonly body: () => Generator<Work<unknown, unknown>, unknown, never>;
	  }
	| { readonly kind: "succeed"; readonly value: unknown }
	| { readonly kind: "fail"; readonly error: unknown }
	| {
			readonly kind: "map";
			readonly work: Work<unknown, unknown>;
			readonly f: (value: never) => unknown;
	  }
	| {
			readonly kind: "violated";
			readonly work: Work<unknown, unknown>;
			readonly constraint: Constraint;
			readonly error: () => unknown;
	  }
	| { readonly kind: "withRemoved"; readonly work: Work<unknown, unknown> }
	| { readonly kind: "asVoid"; readonly work: Work<unknown, unknown> }
	| { readonly kind: "afterCommit"; readonly effect: Effect.Effect<void> };

const prototype = {
	*[Symbol.iterator](this: Work<unknown, unknown>) {
		return (yield this) as unknown;
	},
	pipe() {
		// biome-ignore lint/complexity/noArguments: Effect's own pipe reads them this way.
		return pipeArguments(this, arguments);
	},
};

export function make<A, E, M extends Mode>(op: Operation): Work<A, E, M> {
	const work = Object.create(prototype) as { [operation]: Operation };
	work[operation] = op;
	return work as Work<A, E, M>;
}

const isWork = (value: unknown): value is Work<unknown, unknown> =>
	typeof value === "object" && value !== null && operation in value;

/** A failure the work names in its error type, carried out of the run. */
export class Failure {
	constructor(readonly error: unknown) {}
}

/** Something other than database work was put inside database work, past the type checker. */
export class NotDatabaseWork extends Error {
	constructor() {
		super(
			"Only database work runs inside database work: an Effect, a promise or an async function cannot",
		);
		this.name = "NotDatabaseWork";
	}
}

/** Database work was started while other database work, or a transaction, was open around it. */
export class NestedDatabaseCall extends Error {
	constructor(inside: "database work" | "an open transaction") {
		super(`Database work was started from inside ${inside}`);
		this.name = "NestedDatabaseCall";
	}
}

/** A statement did something other than make its one Prisma call and return it. */
export class StatementRefused extends Error {
	constructor(why: string) {
		super(why);
		this.name = "StatementRefused";
	}
}

interface Run {
	readonly client: AnyClient;
	readonly mode: Mode;
	/** The writes made so far, for the live change stream; a read makes none. */
	readonly noted: NotedWrite[];
	readonly after: Effect.Effect<void>[];
	readonly removed: boolean;
}

/** How deep in a statement, a mapper or a `gen` body the thread is: work started there is refused. */
let inside = 0;
function own<T>(code: () => T): T {
	inside++;
	try {
		return code();
	} finally {
		inside--;
	}
}

/** Refuses a promise, an Effect or work where a plain value belongs: waiting for one would hold the transaction open. */
function plain<T>(value: T): T {
	if (isWork(value))
		throw new StatementRefused(
			"Database work was handed back as a value: yield* it",
		);
	const thenable =
		typeof value === "object" &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function";
	if (!thenable && !Effect.isEffect(value)) return value;
	// Dropped, so its own failure is not also reported as unhandled.
	if (thenable) Promise.resolve(value).catch(() => {});
	throw new NotDatabaseWork();
}

/** One Prisma call a statement made. */
interface Call {
	readonly promise: unknown;
	readonly model?: string;
	readonly operation: string;
	readonly args?: unknown;
	readonly writes: boolean;
	readonly sql?: string;
}
interface Statement {
	live: boolean;
	readonly calls: Call[];
}

const modelOf = (key: string) => key.charAt(0).toUpperCase() + key.slice(1);
const ENDED = "A statement's client was used after the statement ended";
/** The text of a raw query's first part, as a tagged template or `Prisma.sql` gives it. */
const sqlOf = (first: unknown): string => {
	if (Array.isArray(first)) return String(first[0] ?? "");
	const sql = (first as { sql?: unknown } | null)?.sql;
	return typeof sql === "string" ? sql : "";
};

/**
 * The client one statement is written against. A removed project's rows stay out of lists unless
 * asked for, each call is recorded so the statement can be held to one, and it ends with the statement.
 */
function facade(run: Run, statement: Statement): AnyClient {
	return new Proxy(run.client, {
		get(client, key) {
			if (!statement.live) throw new StatementRefused(ENDED);
			if (typeof key !== "string") return Reflect.get(client, key);
			const value = client[key];
			if (key === "$queryRaw" || key === "$executeRaw")
				return (...args: unknown[]) => {
					const promise = Reflect.apply(
						value as (...a: unknown[]) => unknown,
						client,
						args,
					);
					statement.calls.push({
						promise,
						operation: key,
						writes: key === "$executeRaw",
						sql: sqlOf(args[0]),
					});
					return promise;
				};
			if (key.startsWith("$"))
				throw new StatementRefused(`A statement cannot call ${key}`);
			if (typeof value !== "object" || value === null) return value;
			return modelFacade(modelOf(key), value as AnyClient, run, statement);
		},
	});
}

type Delegate = (args?: { where?: object }) => unknown;

function modelFacade(
	model: string,
	delegate: AnyClient,
	run: Run,
	statement: Statement,
): AnyClient {
	const shown = run.removed ? undefined : SHOWN[model];
	return new Proxy(delegate, {
		get(target, key) {
			if (!statement.live) throw new StatementRefused(ENDED);
			const value = target[key as string];
			if (typeof key !== "string" || typeof value !== "function") return value;
			const writes = !READ_OPERATIONS.has(key);
			// A lookup by id still finds a removed project's row.
			const hides = shown && LIST_READS.has(key);
			return (args?: { where?: object }) => {
				// Prisma's own promise, untouched: it runs only when the statement's result is awaited.
				const promise = (value as Delegate).call(
					target,
					hides
						? {
								...args,
								where: args?.where ? { AND: [args.where, shown] } : shown,
							}
						: args,
				);
				statement.calls.push({ promise, model, operation: key, args, writes });
				return promise;
			};
		},
	});
}

const READS = /^\s*(?:SELECT|WITH)\b/i;
const ENDS_TRANSACTION =
	/^\s*(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

async function statementOf(
	op: Extract<Operation, { kind: "statement" }>,
	run: Run,
): Promise<unknown> {
	const statement: Statement = { live: true, calls: [] };
	let returned: unknown;
	try {
		returned = own(() => op.run(facade(run, statement) as never));
	} finally {
		statement.live = false;
	}
	const [call] = statement.calls;
	// Checked before anything is awaited: a Prisma call that was not returned has not run.
	if (!call || statement.calls.length !== 1 || call.promise !== returned)
		throw new StatementRefused(
			"A statement makes one Prisma call and returns it as it is",
		);
	if (call.writes && (run.mode === "read" || !op.writes))
		throw new StatementRefused("A read cannot write");
	if (call.operation === "$queryRaw" && !READS.test(call.sql ?? ""))
		throw new StatementRefused("Raw SQL in a read starts with SELECT or WITH");
	if (call.operation === "$executeRaw") {
		if (!op.changes)
			throw new StatementRefused("Raw SQL that writes goes through writeMany");
		if (ENDS_TRANSACTION.test(call.sql ?? ""))
			throw new StatementRefused(
				"A statement cannot begin or end a transaction",
			);
	}
	const result = await returned;
	if (call.model && call.writes)
		run.noted.push([call.model, call.operation, call.args, result]);
	else if (op.changes && result)
		run.noted.push([op.changes, "updateMany", undefined, undefined]);
	return result;
}

async function interpret(work: unknown, run: Run): Promise<unknown> {
	if (!isWork(work)) throw new NotDatabaseWork();
	const op = work[operation];
	switch (op.kind) {
		case "statement":
			return statementOf(op, run);
		case "succeed":
			return plain(op.value);
		case "fail":
			throw new Failure(op.error);
		case "map": {
			const value = await interpret(op.work, run);
			return plain(own(() => op.f(value as never)));
		}
		case "violated":
			try {
				return await interpret(op.work, run);
			} catch (error) {
				const broke = constraintOf(error);
				if (
					broke?.kind === op.constraint.kind &&
					(!op.constraint.fields ||
						op.constraint.fields.join() === broke.fields?.join())
				)
					throw new Failure(own(op.error));
				throw error;
			}
		case "withRemoved":
			return interpret(op.work, { ...run, removed: true });
		case "asVoid":
			await interpret(op.work, run);
			return undefined;
		case "afterCommit":
			run.after.push(op.effect);
			return undefined;
		case "gen": {
			const steps = own(op.body);
			let step = own(() => steps.next());
			while (!step.done) {
				const yielded = step.value;
				// Not thrown into the body: what it yielded to may have no way to be thrown into.
				if (!isWork(yielded)) throw new NotDatabaseWork();
				let value: unknown;
				try {
					value = await interpret(yielded, run);
				} catch (error) {
					// Thrown where the `yield*` is, as in ordinary code: the named failure itself, or what the database threw.
					const thrown = error instanceof Failure ? error.error : error;
					try {
						step = own(() => steps.throw(thrown) as typeof step);
					} catch (out) {
						// Not caught, or thrown again: it leaves as it came.
						throw out === thrown ? error : out;
					}
					continue;
				}
				step = own(() => steps.next(value as never));
			}
			return plain(step.value);
		}
	}
}

/** Whether the work is at most one statement that reads: nothing it runs can be left committed. */
function readsOnly(work: unknown): boolean {
	if (!isWork(work)) return false;
	const op = work[operation];
	switch (op.kind) {
		case "statement":
			return !op.writes;
		case "succeed":
		case "fail":
			return true;
		case "violated":
		case "withRemoved":
		case "asVoid":
		case "map":
			return readsOnly(op.work);
		default:
			return false;
	}
}

/**
 * How many statements the work runs: none, one, or 2 for more or unknown. A write whose
 * result is mapped counts as more unless `mapped`: a mapper that threw would leave it committed.
 */
function statements(work: unknown, mapped: boolean): 0 | 1 | 2 {
	if (!isWork(work)) return 2;
	const op = work[operation];
	switch (op.kind) {
		case "statement":
			return 1;
		case "succeed":
		case "fail":
			return 0;
		case "violated":
		case "withRemoved":
		case "asVoid":
			return statements(op.work, mapped);
		case "map": {
			const under = statements(op.work, mapped);
			return under === 0 || mapped || readsOnly(op.work) ? under : 2;
		}
		default:
			return 2;
	}
}

/** Whether `whenViolated` may wrap the work: it names the constraint of one statement. */
export const isOneStatement = (work: unknown): boolean =>
	statements(work, true) === 1;

/** What a run left to do once its writes are durable. */
export interface Committed<A> {
	readonly value: A;
	/** Settles once the after-commit actions have run, in the order their transactions committed. */
	readonly settled: Promise<void>;
}

export interface Clients {
	/** The one client that writes. */
	readonly writer: PrismaClient;
	/** A client whose connections are opened read-only: SQLite refuses a write there. */
	readonly reader: PrismaClient;
	/** Told each write once it is committed, and never for one that was rolled back. */
	readonly note: (...write: NotedWrite) => void;
	/** Whether a transaction of code not yet on stores is open around the caller. */
	readonly held: () => boolean;
	/** Told of a live update or an after-commit action that failed: the write it follows stands. */
	readonly failed: (what: string, error: unknown) => void;
}

function enter(clients: Clients): void {
	if (inside) throw new NestedDatabaseCall("database work");
	if (clients.held()) throw new NestedDatabaseCall("an open transaction");
}

/** After-commit actions run one transaction after the other, so a later commit's never overtake an earlier one's. */
const tails = new WeakMap<Clients, Promise<void>>();
const done = Promise.resolve();

/**
 * Runs a read on a read connection. One statement runs alone; several run in one read
 * transaction, so they see one state of the database however many commits land meanwhile.
 */
export function runRead<A, E>(
	clients: Clients,
	work: Work<A, E, "read">,
): Promise<A> {
	enter(clients);
	const run = (client: unknown): Run => ({
		client: client as AnyClient,
		mode: "read",
		noted: [],
		after: [],
		removed: false,
	});
	const reading =
		statements(work, true) < 2
			? interpret(work, run(clients.reader))
			: clients.reader.$transaction((tx) => interpret(work, run(tx)));
	return reading as Promise<A>;
}

/**
 * Runs the work as one transaction: every statement commits or none does. One lone statement
 * needs no BEGIN, unless its result is mapped: a mapper that threw would leave it committed.
 */
export function runTransaction<A, E>(
	clients: Clients,
	work: Work<A, E>,
): Promise<Committed<A>> {
	enter(clients);
	return transact(clients, work);
}

async function transact<A, E>(
	clients: Clients,
	work: Work<A, E>,
): Promise<Committed<A>> {
	const noted: NotedWrite[] = [];
	const after: Effect.Effect<void>[] = [];
	const run = (client: unknown): Run => ({
		client: client as AnyClient,
		mode: "write",
		noted,
		after,
		removed: false,
	});
	const value =
		statements(work, false) < 2
			? await interpret(work, run(clients.writer))
			: await clients.writer.$transaction((tx) => interpret(work, run(tx)));
	// Nothing is awaited between the commit and here, so notes leave in commit order.
	for (const write of noted)
		try {
			clients.note(...write);
		} catch (error) {
			clients.failed("A live update could not be sent", error);
		}
	if (!after.length) return { value: value as A, settled: done };
	const settled = (tails.get(clients) ?? done).then(async () => {
		for (const action of after) {
			const exit = await Effect.runPromiseExit(action);
			if (Exit.isFailure(exit))
				clients.failed(
					"An after-commit action failed",
					Cause.squash(exit.cause),
				);
		}
	});
	tails.set(clients, settled);
	return { value: value as A, settled };
}
