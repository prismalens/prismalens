// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import type { BrowserHostService } from "../../src/host/browser/browser-host.service.js";
import type { DesktopChannel } from "../../src/host/browser/desktop-browser.js";
import type { BrowserToolCall } from "../../src/transport/gateway/tools/browser.js";
import { DesktopPeer } from "./support/desktop-peer.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 20_000 }); // slowest test 1320 ms; a cold streamed engine start can take its 20 s limit

/**
 * The handoff of a tab the desktop's window holds (#1411): who acts on it, and what
 * happens when the window has no room for it or loses it.
 */
const pl = new ScenarioApp();
const peer = new DesktopPeer();

const wire = vi.hoisted(() => ({ channel: undefined as DesktopChannel | undefined }));
vi.mock(import("../../src/host/browser/desktop-browser.js"), async (original) => {
	const real = await original();
	return {
		...real,
		DesktopBrowser: class extends real.DesktopBrowser {
			constructor() {
				super(wire.channel);
			}
		},
	};
});

/** Counts every press that reaches the page; the button is off until a test turns it on. */
const PAGE = `<!doctype html><title>Handoff</title><button disabled>Go</button>
<script>window.presses = 0;
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => window.presses++, true);</script>`;

let site: Server;
let base = "";
let host: BrowserHostService;

beforeAll(async () => {
	site = createServer((req, res) => {
		// Only `/` signs in, so `/blank` shows what the browser still holds.
		res
			.writeHead(200, {
				"content-type": "text/html",
				...(req.url === "/" ? { "set-cookie": "seen=1; Max-Age=600" } : {}),
			})
			.end(PAGE);
	});
	await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
	await peer.start();
	wire.channel = peer;
	await pl.boot();
	const { BrowserHostService } = await import("../../src/host/browser/browser-host.service.js");
	host = pl.resolve<BrowserHostService>(BrowserHostService) as BrowserHostService;
}, 255_000); // the engine's three tries, then the 120 s boot

afterAll(async () => {
	// The peer's profile is under the workspace's temp folder, so it goes first.
	await peer.stop();
	await pl.dispose();
	await new Promise((r) => site.close(r));
}, 120_000);

const call = (threadId: string, c: BrowserToolCall) => host.call(threadId, c, new AbortController().signal);

async function tool<T = Record<string, unknown>>(threadId: string, c: BrowserToolCall): Promise<T> {
	const out = await call(threadId, c);
	if (!("value" in out)) throw new Error(`${c.tool} refused: ${JSON.stringify(out)}`);
	return out.value as T;
}

/** Opens the fixture as the agent; its tab id and the desktop's slot for it, if it has one. */
async function open(threadId: string): Promise<{ tab: string; slot: string | undefined }> {
	const { tab } = await tool<{ tab: string }>(threadId, {
		tool: "pl_browser_tabs",
		action: "open",
		url: `${base}/`,
	});
	return { tab, slot: host.threadTabs(threadId).find((t) => t.id === tab)?.guest?.slot };
}

const read = async (threadId: string, expression: string): Promise<string> =>
	(await tool<{ result: string }>(threadId, { tool: "pl_browser_run_script", script: expression })).result;

async function click(threadId: string): Promise<BrowserToolCall> {
	const { snapshot } = await tool<{ snapshot: string }>(threadId, { tool: "pl_browser_snapshot" });
	const ref = /button "Go"[^\n]*\[ref=(e\d+)\]/.exec(snapshot)?.[1];
	if (!ref) throw new Error(`no Go button in ${snapshot}`);
	return { tool: "pl_browser_act", ref, action: { kind: "click" } };
}

/** The backend has heard what the desktop just told it. */
const heard = () => new Promise<void>((r) => setImmediate(r));

const CONTROL = {
	failure: {
		error: "disabled",
		message: "The user has control of this tab.",
		next: "Wait for the user to hand it back, then take a new snapshot before acting again.",
	},
};

describe("The person takes over a tab in the desktop window (#1411)", () => {
	it("Given a click that is waiting, When the person acts, Then it is aborted, the next act answers disabled and no agent input reaches the page", async () => {
		const id = "takeover";
		const { slot } = await open(id);
		const act = await click(id);
		const slow = call(id, act);
		await eventually(async () => host.threadTabs(id)[0]?.busy, (busy) => busy === true, "the click to start");
		const inputsBefore = peer.inputs.length;
		peer.personActs(slot as string);
		const aborted = await slow;
		expect(aborted).toStrictEqual({
			failure: {
				error: "disabled",
				message: "The user has control of this tab.",
				next: "Take a new snapshot before acting again.",
			},
		});
		expect(host.threadTabs(id)[0]?.owner).toBe("human");
		expect(await call(id, act)).toStrictEqual(CONTROL);
		await peer.must(slot as string).page.evaluate(() => {
			(document.querySelector("button") as HTMLButtonElement).disabled = false;
		});
		expect(await peer.must(slot as string).page.evaluate("window.presses")).toBe(0);
		expect(peer.inputs.slice(inputsBefore)).toStrictEqual([]);
	});

	it("When the person hands the tab back, Then the desktop is told and the agent's click reaches the page", async () => {
		const id = "handback";
		const { tab, slot } = await open(id);
		await peer.must(slot as string).page.evaluate(() => {
			(document.querySelector("button") as HTMLButtonElement).disabled = false;
		});
		const act = await click(id);
		peer.personActs(slot as string);
		await eventually(async () => host.threadTabs(id)[0]?.owner, (o) => o === "human", "the takeover");
		expect(await call(id, act)).toStrictEqual(CONTROL);
		expect(host.control(id, tab, "agent").owner).toBe("agent");
		await heard();
		expect(peer.must(slot as string).owner).toBe("agent");
		expect((await tool(id, await click(id))).did).toBe('Clicked "Go"');
		expect(await read(id, "window.presses")).toBe("1");
	});
});

describe("A later turn of the thread uses the tabs it left open (#1411)", () => {
	const isLive = (status: string) => ["pending", "queued", "running"].includes(status);
	const running = async (id: string) => isLive((await pl.thread(id)).status);

	/** What the desktop was told about who is using this tab. */
	const uses = (slot: string) =>
		peer.heard.flatMap((c) => (c.type === "in-use" && c.tab === slot ? [c.inUse] : []));

	let threads = 0;
	/**
	 * A thread whose first turn has ended, so a tab opened now belongs to no turn.
	 * The fake reads its session from the first prompt only; `live-stuck` holds later turns too.
	 */
	async function idleThread(): Promise<string> {
		const warm = `warm-${++threads}`;
		releaseRun(warm, pl.fakeState);
		const id = await pl.startChat(`Warm up fake-session:live-stuck ${warm}`, "auto");
		await eventually(() => running(id), (r) => !r, "the first turn to end", 60_000);
		return id;
	}

	/** Starts a turn that makes no browser call and stays running until released. */
	async function heldTurn(id: string): Promise<() => Promise<void>> {
		const hold = `hold-${id}`;
		await pl.api(`${threadPath(id)}/messages`, {
			method: "POST",
			body: { text: `Look again ${hold}` },
		});
		return async () => {
			releaseRun(hold, pl.fakeState);
			await eventually(() => running(id), (r) => !r, "the turn to end", 60_000);
		};
	}

	it("When a turn starts, Then the agent's tab is in use before any browser call, and no longer once it ends", async () => {
		const id = await idleThread();
		const { slot } = await open(id);
		expect(uses(slot as string)).toStrictEqual([]);
		const end = await heldTurn(id);
		await eventually(async () => uses(slot as string), (u) => u.length > 0, "the tab to be in use");
		const { status, error } = await pl.thread(id);
		const seen = `status ${status}, error ${JSON.stringify(error)}, tab told ${JSON.stringify(uses(slot as string))}`;
		expect(isLive(status), seen).toBe(true);
		expect(uses(slot as string)).toStrictEqual([true]);
		await end();
		await eventually(async () => uses(slot as string), (u) => u.length > 1, "the tab to be let go");
		expect(uses(slot as string)).toStrictEqual([true, false]);
	}, 150_000);

	it("Given a tab the person has control of, When a turn starts, Then it is not in use", async () => {
		const id = await idleThread();
		const theirs = await open(id);
		const agents = await open(id);
		host.control(id, theirs.tab, "human");
		const end = await heldTurn(id);
		// The agent's tab is opened after, so hearing of it means the person's was passed over.
		await eventually(async () => uses(agents.slot as string), (u) => u.length > 0, "the agent's tab to be in use");
		expect(uses(theirs.slot as string)).toStrictEqual([]);
		await end();
	}, 150_000);

	it("Given a turn in progress, When the agent's page opens a popup, Then the popup is in use too", async () => {
		const id = await idleThread();
		const { slot } = await open(id);
		const end = await heldTurn(id);
		await eventually(async () => uses(slot as string), (u) => u.length > 0, "the tab to be in use");
		peer.opensPopup(slot as string, `${base}/blank`);
		const popup = await eventually(
			async () => host.threadTabs(id).find((t) => t.guest && t.guest.slot !== slot)?.guest?.slot,
			(s) => s !== undefined,
			"the popup to open",
		);
		await eventually(async () => uses(popup as string), (u) => u.length > 0, "the popup to be in use");
		expect(uses(popup as string)).toStrictEqual([true]);
		await end();
	}, 150_000);
});

describe("Tabs past the thread's limit (#1411)", () => {
	it("Given 7 tabs, When the page opens two popups at once, Then only one opens", async () => {
		const id = "popups";
		const { slot } = await open(id);
		for (let i = 0; i < 6; i++) await open(id);
		const asked = peer.heard.length;
		peer.opensPopup(slot as string, `${base}/blank`);
		peer.opensPopup(slot as string, `${base}/blank`);
		// Both pass the cap before either attaches; the one over it is closed once it has.
		const heardNow = () => peer.heard.slice(asked).filter((c) => c.type === "open" || c.type === "close");
		await vi.waitFor(() => expect(heardNow().some((c) => c.type === "close")).toBe(true), { timeout: 15_000 });
		const opened = heardNow().filter((c) => c.type === "open").map((c) => c.tab);
		const closed = new Set(heardNow().filter((c) => c.type === "close").map((c) => c.tab));
		expect(opened).toHaveLength(2);
		expect([...closed].filter((t) => opened.includes(t))).toHaveLength(1);
		expect(closed.size).toBe(1);
		expect(host.threadTabs(id)).toHaveLength(8);
		for (const t of host.threadTabs(id)) await tool(id, { tool: "pl_browser_tabs", action: "close", tab: t.id });
	});
});

describe("The host's own engine closing (#1411)", () => {
	it("When it closes, Then the desktop's tabs stay open", async () => {
		const id = "engine-close";
		const { tab } = await open(id);
		peer.setWindow(false);
		await heard();
		await open(id);
		peer.setWindow(true);
		await heard();
		const engine = (host as unknown as { engine: { context: { close(): Promise<void> } } | null }).engine;
		await engine?.context.close();
		await heard();
		expect(host.threadTabs(id).map((t) => t.id)).toStrictEqual([tab]);
	});
});

describe("Browser settings changed at once (#1411)", () => {
	it("When two changes arrive together, Then both are kept", async () => {
		const before = await host.settings();
		try {
			await Promise.all([host.setSettings({ links: "thread" }), host.setSettings({ agentBrowser: false })]);
			expect(await host.settings()).toMatchObject({ links: "thread", agentBrowser: false });
		} finally {
			await host.setSettings(before);
		}
	});
});

describe("A desktop window that cannot hold a tab (#1411)", () => {
	it("Given no window, When the agent opens a tab, Then it is streamed and the desktop is asked nothing", async () => {
		peer.setWindow(false);
		await heard();
		const asked = peer.heard.length;
		const { tab, slot } = await open("no-window");
		peer.setWindow(true);
		await heard();
		expect(slot).toBe(undefined);
		expect(host.threadTabs("no-window")).toMatchObject([{ id: tab, url: `${base}/`, ownSignIns: true }]);
		expect(peer.heard.slice(asked)).toStrictEqual([]);
	});

	it("Given a window that never attaches the tab, When 10 s pass, Then the tab is closed there and opens streamed", async () => {
		const clock = await import("../../src/host/clock.js");
		const armed: Array<() => void> = [];
		// Only the tab's own wait: other work in the app, such as a git read, arms 10 s timers on this clock too.
		const forTab = () => new Error().stack?.includes("desktop-browser.ts");
		clock.useTimers({
			setTimeout: ((fn: () => void, ms?: number) =>
				ms === 10_000 && forTab() ? armed.push(fn) : setTimeout(fn, ms)) as typeof setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
		});
		peer.attaches = false;
		const asked = peer.heard.length;
		try {
			const opening = open("never-attaches");
			await vi.waitFor(() => expect(peer.heard.slice(asked).map((c) => c.type)).toStrictEqual(["open"]));
			expect(armed).toHaveLength(1);
			armed[0]?.();
			const { tab, slot } = await opening;
			const [first, second] = peer.heard.slice(asked);
			expect([first?.type, second?.type]).toStrictEqual(["open", "close"]);
			expect(slot).toBe(undefined);
			expect(host.threadTabs("never-attaches")).toMatchObject([{ id: tab, url: `${base}/`, ownSignIns: true }]);
		} finally {
			clock.useTimers(null);
			peer.attaches = true;
		}
	});

	it("Given a tab the window loses, When the agent calls again, Then it answers not_found saying so, once", async () => {
		const id = "lost";
		const { tab, slot } = await open(id);
		await peer.lose(slot as string);
		await eventually(async () => host.threadTabs(id).length, (n) => n === 0, "the tab to go");
		expect(await call(id, { tool: "pl_browser_snapshot" })).toStrictEqual({
			failure: {
				error: "not_found",
				message: `Tab ${tab} is gone: the PrismaLens window that held it reloaded or closed, or its page crashed.`,
				next: "Call pl_browser_tabs to see what is open, or open the page again with pl_browser_navigate.",
			},
		});
		expect(await tool(id, { tool: "pl_browser_tabs", action: "list" })).toStrictEqual({ current: null, tabs: [] });
	});
});

describe("Clear signs out of both browsers (#1411)", () => {
	/** One signed-in tab in each browser. */
	async function signInBoth(id: string): Promise<void> {
		await open(id);
		peer.setWindow(false);
		await heard();
		await open(id);
		peer.setWindow(true);
		await heard();
		expect(await read(id, "document.cookie")).toBe('"seen=1"');
		expect(await peer.cookieCounts()).toStrictEqual({ site: 1, others: 0 });
	}

	it("When the desktop clears its own too, Then both are signed out, every tab closes and the result names both", async () => {
		const id = "clear";
		await signInBoth(id);
		const slots = [...peer.tabs.keys()];
		expect(await host.clear()).toStrictEqual({ desktop: true, web: true });
		await heard();
		expect(host.threadTabs(id)).toStrictEqual([]);
		expect(slots.filter((s) => peer.tabs.has(s))).toStrictEqual([]);
		expect(await peer.cookieCounts()).toStrictEqual({ site: 0, others: 0 });
		peer.setWindow(false);
		await heard();
		await tool(id, { tool: "pl_browser_tabs", action: "open", url: `${base}/blank` });
		peer.setWindow(true);
		await heard();
		expect(await read(id, "document.cookie")).toBe('""');
	});

	it("When two clears run at once, Then both hear the desktop's answer", async () => {
		expect(await Promise.all([host.clear(), host.clear()])).toStrictEqual([
			{ desktop: true, web: true },
			{ desktop: true, web: true },
		]);
	});

	it("Given a clear that timed out, When its late answer arrives during the next clear, Then the next clear keeps its own answer", async () => {
		const clock = await import("../../src/host/clock.js");
		const timeouts: Array<() => void> = [];
		clock.useTimers({
			setTimeout: ((fn: () => void, ms?: number) =>
				ms === 15_000 ? timeouts.push(fn) : setTimeout(fn, ms)) as typeof setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
		});
		const held: Array<() => void> = [];
		peer.heldClears = held;
		try {
			const first = host.clear();
			await vi.waitFor(() => expect(held).toHaveLength(1));
			timeouts[0]?.();
			expect(await first).toStrictEqual({ desktop: false, web: true });
			peer.clears = false;
			const second = host.clear();
			await vi.waitFor(() => expect(held).toHaveLength(2));
			held[0]?.();
			await heard();
			held[1]?.();
			expect(await second).toStrictEqual({ desktop: false, web: true });
		} finally {
			clock.useTimers(null);
			peer.heldClears = null;
			peer.clears = true;
		}
	});

	it("When the desktop does not clear, Then the result names only the web browser", async () => {
		peer.clears = false;
		try {
			expect(await host.clear()).toStrictEqual({ desktop: false, web: true });
		} finally {
			peer.clears = true;
		}
	});
});
