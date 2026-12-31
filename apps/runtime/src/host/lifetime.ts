// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as clock from "./clock.js";

/** What a service does for as long as its scope is open; closing the scope ends it. */
export type Lifetime = Effect.Effect<void, never, Scope.Scope>;

/** A stop that comes meanwhile waits for `work`: a write under way must not outlive the database. */
const settled = (work: () => unknown): Effect.Effect<void> =>
	Effect.uninterruptible(
		Effect.suspend(() => {
			const result = work();
			return result instanceof Promise
				? Effect.asVoid(Effect.promise(() => result))
				: Effect.void;
		}),
	);

/** Work done once at the start; what comes after it waits for its end. */
export const once = (work: () => unknown): Lifetime => settled(work);

/** Runs `start`, then `stop` when the scope closes. A `start` that fails has no `stop`. */
export const between = (start: () => unknown, stop: () => unknown): Lifetime =>
	Effect.acquireRelease(settled(start), () => settled(stop));

/** Work left for the stop; it comes after the stop of whatever follows it. */
export const atStop = (stop: () => unknown): Lifetime =>
	between(() => undefined, stop);

/** One after another; the scope ends them in reverse. */
export const inOrder = (...lifetimes: Lifetime[]): Lifetime =>
	Effect.forEach(lifetimes, (lifetime) => lifetime, { discard: true });

/**
 * Runs `pass` every `ms`, and once `first` ms after the start when given. A turn that comes due
 * during a pass is skipped. Closing the scope aborts `stopping`, then waits for the pass under way.
 */
export const every = (
	ms: number,
	pass: (stopping: AbortSignal) => unknown,
	failed: (error: unknown) => void,
	{ first }: { first?: number } = {},
): Lifetime =>
	Effect.suspend(() => {
		const stopping = new AbortController();
		let boot: NodeJS.Timeout | undefined;
		let timer: NodeJS.Timeout | undefined;
		let running: Promise<void> | null = null;
		const turn = () => {
			if (running || stopping.signal.aborted) return;
			running = (async () => {
				try {
					await pass(stopping.signal);
				} catch (error) {
					failed(error);
				}
			})().finally(() => {
				running = null;
			});
		};
		return between(
			() => {
				if (first !== undefined) boot = clock.setTimeout(turn, first);
				timer = clock.setInterval(turn, ms);
				// A background pass must never be the reason the process stays alive.
				boot?.unref();
				timer.unref();
			},
			() => {
				clock.clearTimeout(boot);
				clock.clearInterval(timer);
				stopping.abort();
				return running;
			},
		);
	});

/** Every failure, thrown as itself when it is the only one. */
function thrown(cause: Cause.Cause<never>): unknown {
	const errors = cause.reasons
		.filter(Cause.isDieReason)
		.map((reason) => reason.defect);
	return errors.length > 1
		? new AggregateError(errors, errors.map(String).join("; "))
		: (errors[0] ?? new Error("Stopped before it had started"));
}

/** One run of a lifetime, from its start to its stop. */
export class Running {
	private readonly scope = Scope.makeUnsafe();
	private starting: Fiber.Fiber<void> | undefined;
	private stopping: Promise<void> | undefined;

	constructor(private readonly lifetime: Lifetime) {}

	/**
	 * Resolves once everything the lifetime does before it settles down is done. A start that fails,
	 * or that a stop interrupts, ends what it had begun before it rejects.
	 */
	async start(): Promise<void> {
		if (this.stopping) throw new Error("Stopped before it had started");
		const starting = Effect.runFork(
			// Known before the first step runs, which may itself ask for the stop.
			Effect.withFiber<void, never, never>((fiber) => {
				this.starting = fiber as Fiber.Fiber<void>;
				return Scope.provide(this.lifetime, this.scope);
			}),
		);
		const exit = await Effect.runPromise(Fiber.await(starting));
		if (Exit.isSuccess(exit)) return;
		// Its own failure is the news; one of the stop is thrown to whoever calls `stop`.
		await this.stop().catch(() => undefined);
		throw thrown(exit.cause);
	}

	/** Ends what `start` began, the last first. Every caller waits for the same end and hears its failure. */
	stop(): Promise<void> {
		this.stopping ??= (async () => {
			if (this.starting)
				await Effect.runPromise(Fiber.interrupt(this.starting));
			const exit = await Effect.runPromise(
				Effect.exit(Scope.close(this.scope, Exit.void)),
			);
			if (Exit.isFailure(exit)) throw thrown(exit.cause);
		})();
		return this.stopping;
	}
}
