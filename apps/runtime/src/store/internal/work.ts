// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Effect } from "effect/Effect";
import { type Pipeable, pipeArguments } from "effect/Pipeable";
import { type ConstraintKind, constraintOf } from "../errors.js";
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
/** The client a read is written against: each model's reads, and read-only raw SQL. */
export type ReadClient = {
	readonly [K in keyof Models]: Pick<
		Models[K],
		Extract<ReadOperation, keyof Models[K]>
	>;
} & Pick<Prisma.TransactionClient, "$queryRaw">;
/** The client a write is written against. */
export type WriteClient = Models &
	Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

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
			readonly constraint: ConstraintKind;
			readonly error: () => unknown;
	  }
	| { readonly kind: "withRemoved"; readonly work: Work<unknown, unknown> }
	| { readonly kind: "afterCommit"; readonly effect: Effect<void> };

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
			"Only database work runs inside database work: an Effect, a promise or a call on another client cannot",
		);
		this.name = "NotDatabaseWork";
	}
}

interface Run {
	readonly client: AnyClient;
	/** The writes made so far, for the live change stream; a read makes none. */
	readonly noted?: NotedWrite[];
	readonly after: Effect<void>[];
	readonly removed: boolean;
}

const modelOf = (key: string) => key.charAt(0).toUpperCase() + key.slice(1);

/**
 * The client a statement is written against: a removed project's rows stay out of lists
 * unless asked for, and each write is noted so its live update can wait for the commit.
 */
function facade(run: Run): AnyClient {
	const delegates = new Map<string, unknown>();
	return new Proxy(run.client, {
		get(client, key) {
			if (typeof key !== "string") return Reflect.get(client, key);
			const value = client[key];
			if (key.startsWith("$"))
				return typeof value === "function" ? value.bind(client) : value;
			if (typeof value !== "object" || value === null) return value;
			let delegate = delegates.get(key);
			if (!delegate) {
				delegate = modelFacade(modelOf(key), value as AnyClient, run);
				delegates.set(key, delegate);
			}
			return delegate;
		},
	});
}

type Call = (args?: { where?: object }) => PromiseLike<unknown>;

function modelFacade(model: string, delegate: AnyClient, run: Run): AnyClient {
	const shown = run.removed ? undefined : SHOWN[model];
	return new Proxy(delegate, {
		get(target, key) {
			const value = target[key as string];
			if (typeof key !== "string" || typeof value !== "function") return value;
			const call = (value as Call).bind(target);
			if (READ_OPERATIONS.has(key)) {
				// A lookup by id still finds a removed project's row.
				if (!shown || !LIST_READS.has(key)) return call;
				return (args?: { where?: object }) =>
					call({
						...args,
						where: args?.where ? { AND: [args.where, shown] } : shown,
					});
			}
			const { noted } = run;
			if (!noted) return call;
			return (args?: { where?: object }) =>
				call(args).then((result) => {
					noted.push([model, key, args, result]);
					return result;
				});
		},
	});
}

async function interpret(work: unknown, run: Run): Promise<unknown> {
	if (!isWork(work)) throw new NotDatabaseWork();
	const op = work[operation];
	switch (op.kind) {
		case "statement":
			return op.run(facade(run) as never);
		case "succeed":
			return op.value;
		case "fail":
			throw new Failure(op.error);
		case "map":
			return op.f((await interpret(op.work, run)) as never);
		case "violated":
			try {
				return await interpret(op.work, run);
			} catch (error) {
				if (constraintOf(error) === op.constraint)
					throw new Failure(op.error());
				throw error;
			}
		case "withRemoved":
			return interpret(op.work, { ...run, removed: true });
		case "afterCommit":
			run.after.push(op.effect);
			return undefined;
		case "gen": {
			const steps = op.body();
			let step = steps.next();
			while (!step.done)
				step = steps.next((await interpret(step.value, run)) as never);
			return step.value;
		}
	}
}

/** One statement, however its result is mapped: SQLite runs it whole without a BEGIN. */
function isLone(work: unknown): boolean {
	if (!isWork(work)) return false;
	const op = work[operation];
	if (op.kind === "statement") return true;
	return op.kind === "map" ||
		op.kind === "violated" ||
		op.kind === "withRemoved"
		? isLone(op.work)
		: false;
}

/** What a run left to do once its writes are durable. */
export interface Committed<A> {
	readonly value: A;
	/** After-commit actions, in the order they were registered. */
	readonly after: ReadonlyArray<Effect<void>>;
}

export interface Clients {
	readonly client: PrismaClient;
	/** Told each write once it is committed, and never for one that was rolled back. */
	readonly note: (...write: NotedWrite) => void;
}

/** Runs a read on the client itself: outside a transaction, so on a read connection. */
export async function runRead<A, E>(
	{ client }: Clients,
	work: Work<A, E, "read">,
): Promise<A> {
	const run: Run = {
		client: client as unknown as AnyClient,
		after: [],
		removed: false,
	};
	return (await interpret(work, run)) as A;
}

/**
 * Runs the work as one transaction: every statement commits or none does. One lone statement
 * needs no BEGIN: SQLite commits it whole on its own.
 */
export async function runTransaction<A, E>(
	{ client, note }: Clients,
	work: Work<A, E>,
): Promise<Committed<A>> {
	const noted: NotedWrite[] = [];
	const after: Effect<void>[] = [];
	const lone = isLone(work);
	const value = lone
		? await interpret(work, {
				client: client as unknown as AnyClient,
				noted,
				after,
				removed: false,
			})
		: await client.$transaction((tx) =>
				interpret(work, {
					client: tx as unknown as AnyClient,
					noted,
					after,
					removed: false,
				}),
			);
	for (const write of noted) note(...write);
	return { value: value as A, after };
}
