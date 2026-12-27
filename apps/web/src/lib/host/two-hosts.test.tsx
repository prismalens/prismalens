// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	readJournal,
	writeJournal,
} from "@/components/thread/composer/draft-store";
import {
	rememberedLayout,
	rememberLayout,
} from "@/components/thread/panel/panel-model";
import { reconnectNow, streamUp } from "@/lib/api/live-refresh";
import { applyChange, startLiveStream } from "@/lib/api/live-stream";
import { askPicks, setAskPicks } from "@/lib/ask-picks";
import { keepThreadView, threadView } from "@/lib/reading-place";
import { readSnapshot, writeSnapshot } from "@/lib/thread-window/snapshots";
import type { WindowSnapshot } from "@/lib/thread-window/window-store";
import { closeHost, openHost } from "./paired-hosts";
import { hostOf } from "./session";

const idb = vi.hoisted(() => new Map<string, unknown>());
vi.mock("idb-keyval", () => ({
	createStore: () => ({}),
	get: async (k: string) => idb.get(k),
	set: async (k: string, v: unknown) => void idb.set(k, v),
	del: async (k: string) => void idb.delete(k),
	delMany: async (ks: string[]) => {
		for (const k of ks) idb.delete(k);
	},
	keys: async () => [...idb.keys()],
}));

const openA = (epoch = "e1") =>
	openHost({ id: "a", epoch, base: "/api/hosts/a" });
const openB = () => openHost({ id: "b", epoch: "e1", base: "/api/hosts/b" });
const openHome = () => hostOf(new QueryClient());

const PREFIXES = [
	["/api/hosts/a/", "a"],
	["/api/hosts/b/", "b"],
	["/api/", "home"],
] as const;
const hostAt = (url: URL) =>
	PREFIXES.find(([p]) => url.pathname.startsWith(p))?.[1] ?? "none";
const urlOf = (input: RequestInfo | URL) =>
	new URL(
		input instanceof Request ? input.url : String(input),
		window.location.href,
	);
const STARTED = "2026-01-01T00:00:00.000Z";
const record = (from: string) =>
	new Response(
		JSON.stringify({ id: "x", from, session: { lastActivityAt: STARTED } }),
		{ headers: { "content-type": "application/json" } },
	);

/** Every path asked, and each change stream the stub holds open. */
const asked: string[] = [];
const streams: {
	host: string;
	after: string | null;
	send(m: unknown): void;
	drop(): void;
}[] = [];
/** Holds host A's next record answer until released; it ignores the abort, as a late answer would. */
let holdA: Promise<void> | null = null;

const fetchStub = async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = urlOf(input);
	const host = hostAt(url);
	asked.push(url.pathname);
	if (url.pathname.endsWith("/live/changes")) {
		let out!: ReadableStreamDefaultController<Uint8Array>;
		const body = new ReadableStream<Uint8Array>({
			start: (c) => {
				out = c;
			},
		});
		const signal =
			init?.signal ?? (input instanceof Request ? input.signal : null);
		signal?.addEventListener("abort", () => {
			try {
				out.error(new DOMException("aborted", "AbortError"));
			} catch {}
		});
		streams.push({
			host,
			after: url.searchParams.get("after"),
			send: (m) =>
				out.enqueue(
					new TextEncoder().encode(
						`event: message\ndata: ${JSON.stringify(m)}\n\n`,
					),
				),
			drop: () => out.close(),
		});
		return new Response(body, {
			headers: { "content-type": "text/event-stream" },
		});
	}
	if (host === "a" && holdA) await holdA;
	return record(host);
};

const stops: (() => void)[] = [];
beforeEach(() => {
	vi.stubGlobal("fetch", fetchStub);
	vi.stubGlobal("indexedDB", {});
	vi.stubGlobal("BroadcastChannel", undefined);
});
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
	closeHost("a");
	closeHost("b");
	vi.unstubAllGlobals();
	localStorage.clear();
	idb.clear();
	asked.length = 0;
	streams.length = 0;
	holdA = null;
});

type Host = ReturnType<typeof openA>;
const query = (host: Host) =>
	host.orpc.threadRuns.get.queryOptions({ input: { id: "x" } });
const read = async (host: Host) =>
	(await host.queryClient.fetchQuery(query(host))) as unknown as {
		from: string;
	};
const cached = (host: Host) =>
	host.queryClient.getQueryData(query(host).queryKey) as unknown as
		| { from: string; session: { lastActivityAt: string } }
		| undefined;
const invalidated = (host: Host) =>
	host.queryClient.getQueryState(query(host).queryKey)?.isInvalidated;

describe("two hosts shown by one browser", () => {
	it("the same thread id gives each host its own record from its own address", async () => {
		const a = openA();
		const b = openB();
		const home = openHome();

		await read(a);
		await read(b);
		await read(home);

		expect([cached(a)?.from, cached(b)?.from, cached(home)?.from]).toEqual([
			"a",
			"b",
			"home",
		]);
		expect(asked).toEqual([
			"/api/hosts/a/threads/x",
			"/api/hosts/b/threads/x",
			"/api/threads/x",
		]);
	});

	it("a draft, scroll place, panel layout and ask picks set on A are absent on B and home, and home's draft keeps the plain key", () => {
		const a = openA();
		const b = openB();
		const home = openHome();
		const journal = {
			doc: { type: "doc" as const, content: [] },
			baseRev: 1,
			generation: 1,
			dirty: true,
			at: 1,
			files: [],
		};
		const place = { key: "k", row: "r", top: 7 };
		const layout = {
			...rememberedLayout(home, "x"),
			split: "changes" as const,
			ratio: 0.3,
		};

		writeJournal(a, "thread:x", journal);
		keepThreadView(a, "x", { place });
		rememberLayout(a, "x", layout);
		setAskPicks(a, "x", ["yes"]);

		const seen = (h: Host) => ({
			draft: readJournal(h, "thread:x")?.baseRev ?? null,
			place: threadView(h, "x").place,
			split: rememberedLayout(h, "x").split,
			ratio: rememberedLayout(h, "x").ratio,
			picks: askPicks(h, "x"),
		});
		const nothing = {
			draft: null,
			place: null,
			split: null,
			ratio: 0.5,
			picks: [],
		};
		expect(seen(a)).toEqual({
			draft: 1,
			place,
			split: "changes",
			ratio: 0.3,
			picks: ["yes"],
		});
		expect(seen(b)).toEqual(nothing);
		expect(seen(home)).toEqual(nothing);

		writeJournal(home, "thread:x", { ...journal, baseRev: 9 });
		expect(
			JSON.parse(localStorage.getItem("pl.draft.thread:x") ?? "null")?.baseRev,
		).toBe(9);
		expect(readJournal(a, "thread:x")?.baseRev).toBe(1);
	});

	it("an answer from A arriving after A is closed is rejected and reaches neither cache, while B still reads", async () => {
		const a = openA();
		const b = openB();
		await read(b);
		let release!: () => void;
		holdA = new Promise<void>((r) => {
			release = r;
		});
		const late = read(a).then(
			() => "resolved",
			(e: Error) => e.constructor.name,
		);
		// The bare call has no cache to cancel it: only the host's own abort stops it.
		const bare = a.client.threadRuns.get({ id: "x" }).then(
			() => "resolved",
			(e: Error) => e.name,
		);
		await vi.waitFor(() =>
			expect(asked.filter((p) => p === "/api/hosts/a/threads/x").length).toBe(
				2,
			),
		);

		closeHost("a");
		release();

		expect(await late).toBe("CancelledError");
		expect(await bare).toBe("AbortError");
		expect(cached(a)).toBe(undefined);
		expect(cached(b)?.from).toBe("b");
		await b.queryClient.invalidateQueries();
		asked.length = 0;
		expect((await read(b)).from).toBe("b");
		expect(asked).toEqual(["/api/hosts/b/threads/x"]);
	});

	it("re-opening A with the same pairing returns the same session; a new epoch returns a new, empty one and aborts the old", async () => {
		const first = openA();
		await read(first);

		expect(openA()).toBe(first);
		expect(first.signal.aborted).toBe(false);

		const next = openA("e2");
		expect(next).not.toBe(first);
		expect(next.epoch).toBe("e2");
		expect(first.signal.aborted).toBe(true);
		expect(next.signal.aborted).toBe(false);
		expect(next.queryClient.getQueryCache().getAll()).toEqual([]);
	});

	it("a change frame applied to A marks only A's record stale and patches only A's activity", async () => {
		const a = openA();
		const b = openB();
		const home = openHome();
		await read(a);
		await read(b);
		await read(home);

		applyChange(a.queryClient, {
			cursor: "a.1",
			topics: [],
			activity: [{ id: "x", at: "2026-02-02T00:00:00.000Z" }],
		});
		expect([a, b, home].map((h) => cached(h)?.session.lastActivityAt)).toEqual([
			"2026-02-02T00:00:00.000Z",
			STARTED,
			STARTED,
		]);

		applyChange(a.queryClient, {
			cursor: "a.2",
			topics: ["threadRuns"],
			detail: ["x"],
		});
		expect([a, b, home].map(invalidated)).toEqual([true, false, false]);
	});

	it("each host's stream reconnects after its own last cursor, and A's dropped stream leaves B's up", async () => {
		const a = openA();
		const b = openB();
		stops.push(startLiveStream(a.queryClient));
		stops.push(startLiveStream(b.queryClient));
		const of = (h: string) => streams.filter((s) => s.host === h);
		await vi.waitFor(() => expect(streams.length).toBe(2));
		await vi.waitFor(() =>
			expect([streamUp(a.queryClient), streamUp(b.queryClient)]).toEqual([
				true,
				true,
			]),
		);
		of("a")[0]?.send({ cursor: "epa.5", topics: ["schedules"] });
		of("b")[0]?.send({ cursor: "epb.9", topics: ["schedules"] });
		await new Promise((r) => setTimeout(r, 50));

		of("a")[0]?.drop();
		await vi.waitFor(() => expect(streamUp(a.queryClient)).toBe(false));
		expect(streamUp(b.queryClient)).toBe(true);
		reconnectNow(a.queryClient);
		await vi.waitFor(() => expect(of("a").length).toBe(2));

		of("b")[0]?.drop();
		await vi.waitFor(() => expect(streamUp(b.queryClient)).toBe(false));
		reconnectNow(b.queryClient);
		await vi.waitFor(() => expect(of("b").length).toBe(2));

		expect(of("a").map((s) => s.after)).toEqual([null, "epa.5"]);
		expect(of("b").map((s) => s.after)).toEqual([null, "epb.9"]);
	});

	it("A's cached window is not read under a new epoch, and closing A drops it but keeps B's", async () => {
		const first = openA();
		const b = openB();
		const snap = (gen: number) => ({ v: 1, gen }) as WindowSnapshot;
		writeSnapshot(first, "x", snap(1));
		writeSnapshot(b, "x", snap(2));
		await vi.waitFor(() => expect(idb.size).toBe(2));

		// The key names the pairing, so this holds before any clean-up runs.
		expect(await readSnapshot({ ...first, epoch: "e2" }, "x")).toBe(null);
		expect((await readSnapshot(first, "x"))?.gen).toBe(1);

		const next = openA("e2");
		expect(await readSnapshot(next, "x")).toBe(null);
		writeSnapshot(next, "x", snap(3));
		closeHost("a");
		await vi.waitFor(() => expect([...idb.keys()]).toEqual(["x@b#e1"]));
		writeSnapshot(next, "x", snap(4));
		await new Promise((r) => setTimeout(r, 20));

		expect([...idb.keys()]).toEqual(["x@b#e1"]);
		expect((await readSnapshot(b, "x"))?.gen).toBe(2);
	});
});
