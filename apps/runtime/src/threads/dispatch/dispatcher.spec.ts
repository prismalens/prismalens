// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel


import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalEvent } from "@prismalens/contracts";
import {
	Dispatcher,
	type JobRunner,
	type RunOutcome,
	type RunSink,
} from "./dispatcher.js";
import {
	InProcessEventBus,
	type RelayMessage,
	runAskTopic,
	runCancelTopic,
	runEventsTopic,
	runMessageTopic,
} from "./event-bus.js";
import type { ClaimedJob, JobFields, JobStore } from "./job-store.js";

/** A JobStore stub with just enough behaviour to drive the loop. */
class StubStore implements JobStore {
	pending: JobFields[] = [];
	/** jobId → claim that currently holds the row. */
	claimed = new Map<string, string>();
	completed: Array<{ id: string; status: string; error?: string }> = [];
	released: string[] = [];

	async enqueue(): Promise<string> {
		throw new Error("not used");
	}

	async claim(
		owner: string,
		limit: number,
		_now?: Date,
		admit: (job: JobFields) => boolean | Promise<boolean> = () => true,
	): Promise<ClaimedJob[]> {
		const taken: ClaimedJob[] = [];
		const stay: JobFields[] = [];
		for (const job of this.pending) {
			if (taken.length < limit && (await admit(job))) {
				const claim = `${owner}#${job.id}`;
				taken.push({ ...job, claim });
				this.claimed.set(job.id, claim);
			} else stay.push(job);
		}
		this.pending = stay;
		return taken;
	}

	async complete(
		{ id, claim }: ClaimedJob,
		status: string,
		error?: string,
	): Promise<boolean> {
		if (this.claimed.get(id) !== claim) return false;
		this.claimed.delete(id);
		this.completed.push({ id, status, ...(error ? { error } : {}) });
		return true;
	}

	async findByThread() {
		return null;
	}

	async release({ id }: ClaimedJob): Promise<boolean> {
		this.released.push(id);
		return true;
	}
	async holds({ id, claim }: ClaimedJob): Promise<boolean> {
		return this.claimed.get(id) === claim;
	}
	async cancelIfPending(): Promise<boolean> {
		return false;
	}

	async cancelOrphanedRun(): Promise<boolean> {
		return false;
	}

	async scheduledPastDeadline(): Promise<Array<{ id: string; threadId: string }>> {
		return [];
	}

	async expireScheduledJob(): Promise<boolean> {
		return false;
	}

	async expireScheduled(): Promise<string[]> {
		return [];
	}

	async failRunning(): Promise<string[]> {
		return [];
	}
}

function job(n: number, over: { kind?: string; harness?: string } = {}): JobFields {
	return {
		id: `job-${n}`,
		kind: over.kind ?? "thread-run",
		threadId: `inv-${n}`,
		payload: JSON.stringify({
			threadId: `inv-${n}`,
			...(over.harness ? { harness: over.harness } : {}),
		}),
		priority: 3,
		attempts: 1,
	};
}

/** A runner whose runs only end when the test says so. */
function controllableRunner() {
	const started: ClaimedJob[] = [];
	const finish = new Map<string, (outcome: RunOutcome) => void>();
	const cancelled: string[] = [];
	const killed: string[] = [];
	const sinks = new Map<string, RunSink>();
	const messages: string[] = [];
	const asks: Array<{ askId: string; approve: boolean }> = [];


	const runner: JobRunner = (j, sink) => {
		started.push(j);
		sinks.set(j.id, sink);
		let resolve!: (outcome: RunOutcome) => void;
		const done = new Promise<RunOutcome>((r) => {
			resolve = r;
		});
		finish.set(j.id, resolve);
		return {
			done,
			cancel: () => cancelled.push(j.id),
			message: (said, mode) => {
				messages.push(`${mode}:${said.text}`);
				return mode === "now" ? "sent" : "queued";
			},
			answer: (askId, answer) => {
				const approve =
					answer.kind === "permission" && answer.decision === "approve";
				asks.push({ askId, approve });
				return { outcome: approve ? "approved" : "denied" };
			},
			kill: () => {
				killed.push(j.id);
				sink.onStreamDone();
				resolve({ outcome: "cancelled" });
			},
		};
	};

	return { runner, started, finish, cancelled, killed, sinks, messages, asks };
}

const OPTS = { concurrency: 2 };

describe("Dispatcher", () => {
	let store: StubStore;
	let bus: InProcessEventBus;

	beforeEach(() => {
		store = new StubStore();
		bus = new InProcessEventBus();
	});

	describe("onSettled", () => {
		it("runs once the job's terminal write has committed, with the run's outcome", async () => {
			const { runner, finish } = controllableRunner();
			store.pending = [job(1)];
			let release!: () => void;
			const gate = new Promise<void>((r) => {
				release = r;
			});
			const complete = store.complete.bind(store);
			store.complete = async (id, status, error) => {
				await gate;
				return complete(id, status, error);
			};
			const seen: Array<{ completed: number; outcome: RunOutcome }> = [];
			const dispatcher = new Dispatcher(store, bus, runner, {
				...OPTS,
				onSettled: (_j, outcome) => {
					seen.push({ completed: store.completed.length, outcome });
				},
			});
			await dispatcher.tick();

			finish.get("job-1")?.({ outcome: "failed", error: "harness exited early (code=1 signal=null)" });
			await vi.advanceTimersByTimeAsync(20);
			expect(seen).toEqual([]);

			release();
			await vi.advanceTimersByTimeAsync(20);
			expect(seen).toEqual([
				{ completed: 1, outcome: { outcome: "failed", error: "harness exited early (code=1 signal=null)" } },
			]);
			expect(store.completed).toEqual([
				{ id: "job-1", status: "failed", error: "harness exited early (code=1 signal=null)" },
			]);
		});
	});

	describe("stop during a terminal write", () => {
		it("waits for the write already under way, past its settle timeout, and onSettled still runs before stop returns", async () => {
			const { runner, finish } = controllableRunner();
			store.pending = [job(1)];
			let release!: () => void;
			const gate = new Promise<void>((r) => {
				release = r;
			});
			const complete = store.complete.bind(store);
			store.complete = async (id, status, error) => {
				await gate;
				return complete(id, status, error);
			};
			const settledWith: string[] = [];
			const dispatcher = new Dispatcher(store, bus, runner, {
				...OPTS,
				onSettled: (j) => {
					settledWith.push(j.id);
				},
			});
			await dispatcher.tick();
			finish.get("job-1")?.({ outcome: "failed", error: "harness exited early (code=1 signal=null)" });
			await vi.advanceTimersByTimeAsync(0);

			let stopped = false;
			const stopping = dispatcher.stop(1_000).then(() => {
				stopped = true;
			});
			// Held past stop's own settle timeout: a killed run may give up, a write under way may not.
			await vi.advanceTimersByTimeAsync(5_000);
			expect(stopped).toBe(false);
			expect(settledWith).toEqual([]);

			release();
			await vi.advanceTimersByTimeAsync(20);
			await stopping;
			expect(store.completed).toEqual([
				{ id: "job-1", status: "failed", error: "harness exited early (code=1 signal=null)" },
			]);
			expect(settledWith).toEqual(["job-1"]);
			expect(stopped).toBe(true);
		});
	});

	describe("the global concurrency cap", () => {
		it("never runs more than the cap, however many jobs are waiting", async () => {
			const { runner, started, finish } = controllableRunner();
			store.pending = [1, 2, 3, 4, 5, 6].map((n) => job(n));
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			expect(started).toHaveLength(2);
			expect(dispatcher.running).toBe(2);

			// A second tick while both slots are full must claim nothing at all — an
			// over-claim would strand work on a process that cannot start it.
			await dispatcher.tick();
			expect(started).toHaveLength(2);
			expect(store.pending).toHaveLength(4);

			await dispatcher.stop();
			for (const resolve of finish.values())
				resolve({ outcome: "succeeded" });
		});

		it("claims into a freed slot as soon as a run settles, and no earlier", async () => {
			const { runner, started, finish } = controllableRunner();
			store.pending = [1, 2, 3, 4].map((n) => job(n));
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			expect(started.map((j) => j.id)).toEqual(["job-1", "job-2"]);

			finish.get("job-1")?.({ outcome: "succeeded" });
			await vi.waitFor(() => {
				expect(started).toHaveLength(3);
			});
			// Exactly one slot opened, so exactly one job started.
			expect(started.map((j) => j.id)).toEqual(["job-1", "job-2", "job-3"]);
			expect(dispatcher.running).toBe(2);

			await dispatcher.stop();
		});
	});

	describe("relay + cancel over the EventBus", () => {
		it("publishes run events on the run's relay topic", async () => {
			const { runner, started, finish, sinks } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			const received: RelayMessage[] = [];
			bus.subscribe<RelayMessage>(runEventsTopic("inv-1"), (m) =>
				received.push(m),
			);

			await dispatcher.tick();
			expect(started).toHaveLength(1);

			const sampleEvent: CanonicalEvent = {
				kind: "error",
				runId: "11111111-1111-4111-8111-111111111111",
				branchId: "main",
				path: [],
				seq: 1,
				ts: new Date(0).toISOString(),
				message: "test-event",
			};

			const sink = sinks.get("job-1");
			expect(sink).toBeDefined();
			sink?.onEvent(sampleEvent);
			sink?.onStreamDone();

			expect(received).toEqual([
				{ kind: "event", event: sampleEvent },
				{ kind: "done" },
			]);

			finish.get("job-1")?.({ outcome: "succeeded" });
			await vi.waitFor(() => expect(store.completed).toHaveLength(1));

			await dispatcher.stop();
		});

		it("a cancel meant for another turn of the thread leaves its run alone", async () => {
			const { runner, cancelled } = controllableRunner();
			const mine = job(1);
			store.pending = [{ ...mine, payload: JSON.stringify({ threadId: "inv-1", turn: { id: "turn-2" } }) }];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();

			bus.publish(runCancelTopic("inv-1"), { kind: "cancel", turn: "turn-1" });
			expect(cancelled).toEqual([]);
			bus.publish(runCancelTopic("inv-1"), { kind: "cancel", turn: "turn-2" });
			expect(cancelled).toEqual(["job-1"]);
			await dispatcher.stop();
		});

		it("forwards a cancel published on the run's topic to the running job", async () => {
			const { runner, cancelled, finish } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			const receivers = bus.publish(runCancelTopic("inv-1"), { kind: "cancel" });

			// The receiver count is the cancel path's contract: zero means nobody holds
			// the run and the API must write the terminal state itself.
			expect(receivers).toBe(1);
			expect(cancelled).toEqual(["job-1"]);

			finish.get("job-1")?.({ outcome: "cancelled" });
			await vi.waitFor(() => expect(store.completed).toHaveLength(1));
			await dispatcher.stop();
		});

		it("hands an operator message to the running job and relays its answer (#743)", async () => {
			const { runner, messages, finish } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			const answers: Array<string | null> = [];
			bus.publish(runMessageTopic("inv-1"), {
				said: { text: "check the TTL", origin: { kind: "person" } },
				mode: "now",
				reply: (s: string | null) => answers.push(s),
			});
			expect(messages).toEqual(["now:check the TTL"]);
			expect(answers).toEqual(["sent"]);

			finish.get("job-1")?.({ outcome: "succeeded" });
			await vi.waitFor(() => expect(store.completed).toHaveLength(1));
			expect(
				bus.publish(runMessageTopic("inv-1"), { text: "late", mode: "queue", reply: () => {} }),
			).toBe(0);
			await dispatcher.stop();
		});

		it("drops the cancel subscription once the run settles — a late cancel finds nobody", async () => {
			const { runner, finish } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			finish.get("job-1")?.({ outcome: "succeeded" });
			await vi.waitFor(() => expect(store.completed).toHaveLength(1));

			expect(bus.publish(runCancelTopic("inv-1"), { kind: "cancel" })).toBe(0);
			await dispatcher.stop();
		});

		it("an ask published on runAskTopic reaches running.answer and the reply carries its return; after the job settles nobody is subscribed", async () => {
			const { runner, finish, asks } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			const replies: Array<string | null> = [];
			const receivers = bus.publish(runAskTopic("inv-1"), {
				askId: "ask-1",
				answer: { kind: "permission", decision: "approve" },
				reply: (o: { outcome: string } | null) =>
					replies.push(o?.outcome ?? null),
			});

			expect(receivers).toBe(1);
			expect(asks).toEqual([{ askId: "ask-1", approve: true }]);
			expect(replies).toEqual(["approved"]);

			finish.get("job-1")?.({ outcome: "succeeded" });
			await vi.waitFor(() => expect(store.completed).toHaveLength(1));

			expect(bus.subscriberCount(runAskTopic("inv-1"))).toBe(0);
			expect(
				bus.publish(runAskTopic("inv-1"), {
					askId: "ask-2",
					answer: { kind: "permission", decision: "approve" },
					reply: () => {},
				}),
			).toBe(0);
			await dispatcher.stop();
		});
	});

	describe("settling", () => {
		it("records a failed outcome terminally", async () => {
			const { runner, finish } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			finish.get("job-1")?.({
				outcome: "failed",
				error: "harness cannot honour the demanded posture",
			});

			await vi.waitFor(() => expect(store.completed).toHaveLength(1));
			expect(store.completed[0]).toMatchObject({
				id: "job-1",
				status: "failed",
			});
			await dispatcher.stop();
		});

		it("a run that ends after stop() leaves its job for boot, never settled as cancelled (#981 OBJ-002)", async () => {
			const { runner, finish } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			await dispatcher.stop();
			finish.get("job-1")?.({ outcome: "cancelled" });
			await vi.advanceTimersByTimeAsync(10);

			expect(store.completed).toEqual([]);
		});

		it("stop() kills in-flight runs", async () => {
			const { runner, killed } = controllableRunner();
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			await dispatcher.tick();
			await dispatcher.stop();

			expect(killed.sort()).toEqual(["job-1", "job-2"]);
			expect(dispatcher.running).toBe(0);
		});
	});
	describe("waking and stopping while a claim is out (#981)", () => {
		it("a tick asked for while a claim is out runs after it, so the recovery wake is not lost (OBJ-016)", async () => {
			const { runner, started } = controllableRunner();
			let release!: () => void;
			const gate = new Promise<void>((r) => {
				release = r;
			});
			const claim = store.claim.bind(store);
			let calls = 0;
			store.claim = async (owner, limit) => {
				calls++;
				if (calls === 1) {
					await gate;
					return [];
				}
				return claim(owner, limit);
			};
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			const first = dispatcher.tick();
			store.pending = [job(1)];
			await dispatcher.tick();
			release();
			await first;

			expect(calls).toBe(2);
			expect(started.map((j) => j.id)).toEqual(["job-1"]);
			await dispatcher.stop();
		});

		it("a claim that rejects after a wake came in still runs the wake's pass (OBJ-016)", async () => {
			const { runner, started } = controllableRunner();
			let fail!: () => void;
			const gate = new Promise<void>((r) => {
				fail = r;
			});
			const claim = store.claim.bind(store);
			let calls = 0;
			store.claim = async (owner, limit) => {
				calls++;
				if (calls === 1) {
					await gate;
					throw new Error("database is locked");
				}
				return claim(owner, limit);
			};
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			const first = dispatcher.tick();
			store.pending = [job(1)];
			await dispatcher.tick();
			fail();
			await first;

			expect(calls).toBe(2);
			expect(started.map((j) => j.id)).toEqual(["job-1"]);
			await dispatcher.stop();
		});

		it("a claim that lands after stop() is handed back and never started (OBJ-017)", async () => {
			const { runner, started } = controllableRunner();
			let land!: () => void;
			const gate = new Promise<void>((r) => {
				land = r;
			});
			const claim = store.claim.bind(store);
			store.claim = async (owner, limit) => {
				await gate;
				return claim(owner, limit);
			};
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);

			const ticking = dispatcher.tick();
			const stopping = dispatcher.stop(1_000);
			land();
			await Promise.all([ticking, stopping]);

			expect(started).toEqual([]);
			expect(store.released).toEqual(["job-1"]);
		});

		it("a stop() during beforeStart hands back that claim and every one after it, starting none", async () => {
			const { runner, started } = controllableRunner();
			let ready!: () => void;
			const prepared = new Promise<void>((r) => {
				ready = r;
			});
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, {
				...OPTS,
				beforeStart: () => prepared,
			});

			const ticking = dispatcher.tick();
			await vi.waitFor(() => expect(store.claimed.size).toBe(2));
			const stopping = dispatcher.stop(1_000);
			ready();
			await Promise.all([ticking, stopping]);

			expect(started).toEqual([]);
			expect(store.released).toEqual(["job-1", "job-2"]);
		});
	});

	describe("a claim that lost its job", () => {
		it("while it waited to start, starts nothing, and the claim after it still starts", async () => {
			const { runner, started } = controllableRunner();
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, {
				...OPTS,
				// A Stop finds no run to ask, so it cancels the row itself.
				beforeStart: async (j) => {
					if (j.id === "job-1") store.claimed.delete(j.id);
				},
			});

			await dispatcher.tick();

			expect(started.map((j) => j.id)).toEqual(["job-2"]);
			expect(dispatcher.running).toBe(1);
			await dispatcher.stop();
		});

		it("ends without taking its slot count or its end from the thread's next run", async () => {
			const { runner, started } = controllableRunner();
			const ends: Array<(o: RunOutcome) => void> = [];
			const ending: JobRunner = (j, sink) => ({
				...runner(j, sink),
				done: new Promise<RunOutcome>((r) => ends.push(r)),
			});
			let claims = 0;
			const claim = store.claim.bind(store);
			store.claim = (_owner, limit) => claim(`claim-${++claims}`, limit);
			const dispatcher = new Dispatcher(store, bus, ending, { ...OPTS, concurrency: 2 });
			store.pending = [job(1)];
			await dispatcher.tick();
			store.claimed.delete("job-1");
			store.pending = [job(1)];
			await dispatcher.tick();
			expect(started.map((j) => j.claim)).toEqual(["claim-1#job-1", "claim-2#job-1"]);

			ends[0]?.({ outcome: "succeeded" });

			await vi.waitFor(() => expect(dispatcher.running).toBe(1));
			expect(store.completed).toEqual([]);
			expect(store.claimed.get("job-1")).toBe("claim-2#job-1");
			expect(dispatcher.turn("inv-1")).not.toBeNull();
			ends[1]?.({ outcome: "failed" });
			await vi.waitFor(() => expect(store.completed).toEqual([{ id: "job-1", status: "failed" }]));
			await dispatcher.stop();
		});
	});

	describe("draining for an update install (#724)", () => {
		it("a drain during beforeStart hands back that claim and every one after it, starting none", async () => {
			const { runner, started } = controllableRunner();
			let ready!: () => void;
			const prepared = new Promise<void>((r) => {
				ready = r;
			});
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, {
				...OPTS,
				beforeStart: () => prepared,
			});

			const ticking = dispatcher.tick();
			await vi.waitFor(() => expect(store.claimed.size).toBe(2));
			dispatcher.drain(true);
			ready();
			await ticking;

			expect(started).toEqual([]);
			expect(store.released).toEqual(["job-1", "job-2"]);
			await dispatcher.stop();
		});

		it("claims nothing while draining, and the queued work starts once restored", async () => {
			const { runner, started } = controllableRunner();
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			dispatcher.drain(true);
			store.pending = [job(1), job(2)];
			await dispatcher.tick();
			expect(started).toEqual([]);
			expect(store.pending).toHaveLength(2);

			dispatcher.drain(false);
			await vi.waitFor(() => expect(started).toHaveLength(2));
			await dispatcher.stop();
		});

		it("hands back a claim that lands after the drain began", async () => {
			const { runner, started } = controllableRunner();
			let land!: () => void;
			const gate = new Promise<void>((r) => {
				land = r;
			});
			const claim = store.claim.bind(store);
			store.claim = async (owner, limit) => {
				await gate;
				return claim(owner, limit);
			};
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			const ticking = dispatcher.tick();
			dispatcher.drain(true);
			land();
			await ticking;
			expect(started).toEqual([]);
			expect(store.released).toEqual(["job-1"]);
			await dispatcher.stop();
		});

		it("restoring admission never lifts a boot hold", async () => {
			const { runner, started } = controllableRunner();
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			dispatcher.hold();
			dispatcher.drain(true);
			dispatcher.drain(false);
			store.pending = [job(1)];
			await dispatcher.tick();
			expect(started).toEqual([]);
			await dispatcher.stop();
		});
	});

	describe("working count for keep-awake", () => {
		/** A runner whose jobs expose a `working` flag the test flips, and whose done can reject. */
		function workingRunner() {
			const flags = new Map<string, boolean>();
			const ends = new Map<
				string,
				{ resolve: (o: RunOutcome) => void; reject: (e: Error) => void }
			>();
			const runner: JobRunner = (j) => {
				flags.set(j.id, true);
				let resolve!: (o: RunOutcome) => void;
				let reject!: (e: Error) => void;
				const done = new Promise<RunOutcome>((res, rej) => {
					resolve = res;
					reject = rej;
				});
				ends.set(j.id, { resolve, reject });
				return {
					done,
					cancel: () => {},
					message: () => "sent",
					answer: () => ({ outcome: "approved" }),
					kill: () => resolve({ outcome: "cancelled" }),
					get working() {
						return flags.get(j.id) ?? true;
					},
				};
			};
			return { runner, flags, ends };
		}

		const working = (d: Dispatcher) => d.working;

		it("is 0 with nothing running", async () => {
			const { runner } = workingRunner();
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			expect(working(dispatcher)).toBe(0);
			await dispatcher.stop();
		});

		it("drops a job that is waiting on an ask and counts it again once resumed", async () => {
			const { runner, flags } = workingRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();
			expect(working(dispatcher)).toBe(1);

			flags.set("job-1", false);
			expect(working(dispatcher)).toBe(0);

			flags.set("job-1", true);
			expect(working(dispatcher)).toBe(1);
			await dispatcher.stop();
		});

		it("counts only the working jobs among a mix of working and waiting", async () => {
			const { runner, flags } = workingRunner();
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();
			expect(working(dispatcher)).toBe(2);

			flags.set("job-2", false);
			expect(working(dispatcher)).toBe(1);
			await dispatcher.stop();
		});

		it("counts a job whose runner exposes no working flag as working", async () => {
			const { runner } = controllableRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();
			expect(working(dispatcher)).toBe(1);
			await dispatcher.stop();
		});

		it("drops a job once its run ends with a failed outcome", async () => {
			const { runner, ends } = workingRunner();
			store.pending = [job(1)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();
			expect(working(dispatcher)).toBe(1);

			ends.get("job-1")?.resolve({ outcome: "failed", error: "harness exited early (code=1 signal=null)" });
			await vi.waitFor(() => expect(working(dispatcher)).toBe(0));
			await dispatcher.stop();
		});

		it("drops a job whose done promise rejects", async () => {
			const { runner, ends } = workingRunner();
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();
			expect(working(dispatcher)).toBe(2);

			ends.get("job-1")?.reject(new Error("runner crashed"));
			await vi.waitFor(() => expect(working(dispatcher)).toBe(1));
			await dispatcher.stop();
		});

		it("is 0 after stop", async () => {
			const { runner } = workingRunner();
			store.pending = [job(1), job(2)];
			const dispatcher = new Dispatcher(store, bus, runner, OPTS);
			await dispatcher.tick();
			expect(working(dispatcher)).toBe(2);

			await dispatcher.stop();
			expect(working(dispatcher)).toBe(0);
		});
	});
});
