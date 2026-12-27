// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One change stream for a page, over this server and every paired computer: a browser allows
 * few connections, and one per computer would use them up. Each computer holds at most one
 * waiting change and one waiting state, so a slow page costs a fixed amount, and they take turns.
 */
import {
	HOME_HOST,
	type HostFrame,
	HostLiveSchema,
	type HostState,
	type LiveBeat,
	type LiveChange,
	type LiveReset,
} from "@prismalens/wire";
import { EventSourceParserStream } from "eventsource-parser/stream";
import {
	type LiveChanges,
	mergeChanges,
} from "../../transport/live/live-changes.js";
import * as clock from "../clock.js";
import { HostError, type PairedHostsService } from "./paired-hosts.service.js";

type Change = LiveChange | LiveReset;

/** A computer that sends nothing for this long, beats included, is asked again. */
const SILENT_MS = 10_000;
const RETRY_MS = { first: 1_000, most: 30_000 };

const merged = (was: Change | undefined, next: Change): Change =>
	!was || "reset" in next
		? next
		: "reset" in was
			? { reset: true, cursor: next.cursor }
			: mergeChanges(was, next);

/** What waits for one page: the states first, then each computer's changes in turn. */
export class FrameLine {
	private readonly states = new Map<string, HostFrame>();
	private readonly changes = new Map<
		string,
		{ epoch: string; change: Change }
	>();
	private wake: (() => void) | null = null;

	state(host: string, epoch: string, state: HostState, cursor?: string): void {
		this.states.set(host, {
			host,
			epoch,
			state,
			...(cursor ? { cursor } : {}),
		});
		this.wake?.();
	}

	change(host: string, epoch: string, change: Change): void {
		const was = this.changes.get(host);
		// Setting a key it holds keeps its place, so a busy computer never moves ahead of a quiet one.
		this.changes.set(host, {
			epoch,
			change: merged(was?.epoch === epoch ? was.change : undefined, change),
		});
		this.wake?.();
	}

	/** Removed or paired again: nothing it said before is sent. */
	drop(host: string): void {
		this.states.delete(host);
		this.changes.delete(host);
	}

	take(): HostFrame | null {
		const [state] = this.states.values();
		if (state) {
			this.states.delete(state.host);
			return state;
		}
		const [next] = this.changes;
		if (!next) return null;
		this.changes.delete(next[0]);
		return { host: next[0], ...next[1] };
	}

	async *frames(signal: AbortSignal): AsyncGenerator<HostFrame> {
		const stop = () => this.wake?.();
		signal.addEventListener("abort", stop, { once: true });
		try {
			while (!signal.aborted) {
				const frame = this.take();
				if (frame) {
					yield frame;
					continue;
				}
				await new Promise<void>((resolve) => {
					this.wake = resolve;
				});
				this.wake = null;
			}
		} finally {
			signal.removeEventListener("abort", stop);
		}
	}
}

export async function* hostChanges(
	hosts: PairedHostsService,
	home: LiveChanges,
	after: Readonly<Record<string, string>>,
	request: AbortSignal | undefined,
): AsyncGenerator<HostFrame> {
	const left = new AbortController();
	const signal = request
		? AbortSignal.any([request, left.signal])
		: left.signal;
	const line = new FrameLine();
	const running = new Map<string, { epoch: string; end: AbortController }>();

	const match = async () => {
		const now = new Map((await hosts.list()).map((h) => [h.id, h.epoch]));
		if (signal.aborted) return;
		for (const [id, { epoch, end }] of running)
			if (now.get(id) !== epoch) {
				end.abort();
				running.delete(id);
				line.drop(id);
			}
		for (const [id, epoch] of now)
			if (!running.has(id)) {
				const end = new AbortController();
				running.set(id, { epoch, end });
				void follow(
					hosts,
					{ id, epoch, after: after[id] },
					line,
					AbortSignal.any([signal, end.signal]),
				);
			}
	};
	const rematch = () => void match().catch(() => undefined);
	const off = () => left.abort();
	hosts.events.on("changed", rematch);
	hosts.events.on("off", off);
	try {
		void (async () => {
			const start = after[HOME_HOST] ?? home.cursor();
			line.state(HOME_HOST, "", "ready", start);
			for await (const change of home.subscribe(signal, start))
				line.change(HOME_HOST, "", change);
		})();
		await match();
		yield* line.frames(signal);
	} finally {
		hosts.events.off("changed", rematch);
		hosts.events.off("off", off);
		left.abort();
	}
}

/** Reads one computer's change stream into `line`, and again after each drop, until `signal` ends. */
async function follow(
	hosts: PairedHostsService,
	host: { id: string; epoch: string; after: string | undefined },
	line: FrameLine,
	signal: AbortSignal,
): Promise<void> {
	let cursor = host.after;
	let wait = RETRY_MS.first;
	while (!signal.aborted) {
		let up = false;
		try {
			for await (const frame of read(hosts, host, cursor, signal)) {
				if (signal.aborted) return;
				cursor = frame.cursor;
				if (!up) {
					up = true;
					wait = RETRY_MS.first;
					line.state(host.id, host.epoch, "ready", cursor);
				}
				if (!("beat" in frame)) line.change(host.id, host.epoch, frame);
			}
			throw new Error("the stream ended");
		} catch (error) {
			if (signal.aborted) return;
			const { state } = hosts.failed(host.id, host.epoch, error);
			line.state(host.id, host.epoch, state);
		}
		await quiet(wait, signal);
		wait = Math.min(wait * 2, RETRY_MS.most);
	}
}

async function* read(
	hosts: PairedHostsService,
	host: { id: string; epoch: string },
	after: string | undefined,
	signal: AbortSignal,
): AsyncGenerator<LiveChange | LiveReset | LiveBeat> {
	const open = await hosts.open(host.id);
	if (open.epoch !== host.epoch) return;
	const silent = new AbortController();
	let timer: ReturnType<typeof clock.setTimeout> | undefined;
	const heard = () => {
		clock.clearTimeout(timer);
		timer = clock.setTimeout(() => silent.abort(), SILENT_MS);
	};
	heard();
	try {
		const res = await fetch(
			`${open.origin}/api/live/changes${after ? `?after=${encodeURIComponent(after)}` : ""}`,
			{
				headers: {
					authorization: `Bearer ${open.key}`,
					accept: "text/event-stream",
				},
				redirect: "manual",
				signal: AbortSignal.any([signal, open.signal, silent.signal]),
			},
		);
		if (res.status === 401) throw new HostError("revoked");
		if (!res.ok || !res.body) throw new HostError("unreachable");
		const events = res.body
			.pipeThrough(new TextDecoderStream())
			.pipeThrough(new EventSourceParserStream());
		for await (const event of events) {
			heard();
			const frame = HostLiveSchema.safeParse(json(event.data));
			if (frame.success) yield frame.data;
		}
	} finally {
		clock.clearTimeout(timer);
	}
}

function json(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function quiet(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clock.clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = clock.setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}
