// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NO_CHECKS } from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type RenderedApp, renderWithApp } from "@/test/render";
import type { PullRequestView } from "../panel/PullRequests";
import { SendTurn } from "../send-turn";
import { OverLine, type OverLineProps } from "./OverLine";

const settle = () =>
	act(async () => {
		await vi.dynamicImportSettled();
		await new Promise((r) => setTimeout(r, 0));
	});
const written: [route: string, input: unknown][] = [];
const writes =
	(route: string, answer: unknown) =>
	(req: { params: Record<string, string>; body: unknown }) => {
		written.push([route, { ...req.params, ...(req.body as object) }]);
		return answer;
	};
const openPr = vi.fn();
const line = (
	p: Partial<OverLineProps>,
	send: (text: string) => Promise<unknown>,
) => (
	<SendTurn.Provider value={send}>
		<OverLine
			threadId="t1"
			live={false}
			agent="claude-code"
			plan={null}
			pulls={[]}
			toolConnections={undefined}
			onOpenPr={openPr}
			{...p}
		/>
	</SendTurn.Provider>
);
async function show(
	p: Partial<OverLineProps> = {},
	o: { commands?: unknown[]; send?: (text: string) => Promise<unknown> } = {},
): Promise<RenderedApp> {
	const app = await renderWithApp(line(p, o.send ?? (async () => {})), {
		api: {
			"threads.commands": { commands: o.commands ?? [] },
			"threads.stopCommand": writes("threads.stopCommand", { stopped: true }),
			"threads.watchPullRequest": writes("threads.watchPullRequest", {}),
			"threads.unwatchPullRequest": writes("threads.unwatchPullRequest", {}),
		},
	});
	await settle();
	return app;
}
const chip = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="over-${id}"]`);
const press = async (el: Element | null | undefined) => {
	await act(async () => (el as HTMLElement).click());
	await settle();
};
const button = (name: string) =>
	[...document.querySelectorAll<HTMLElement>("button")].find(
		(b) => (b.getAttribute("aria-label") ?? b.textContent) === name,
	);
const command = (id: string, line: string) => ({
	id,
	command: line,
	reason: `Why ${id} runs`,
	startedAt: "2026-11-05T11:00:00Z",
});
const pull = (n: number, on: boolean, p: Partial<PullRequestView> = {}) =>
	({
		id: `pr-${n}`,
		url: `https://example.com/acme/orders/pull/${n}`,
		host: "github",
		repo: "acme/orders",
		number: n,
		title: `Change ${n}`,
		state: "open",
		review: "none",
		checks: NO_CHECKS,
		conflicts: false,
		tone: "open",
		source: "agent",
		fetchedAt: "2026-11-05T12:00:00Z",
		...(on && {
			watch: {
				state: "watching",
				reason: null,
				since: "2026-11-05T11:00:00Z",
				until: null,
			},
		}),
		...p,
	}) as PullRequestView;

beforeEach(() => {
	written.length = 0;
	openPr.mockReset();
});

it("shows nothing when nothing goes on", async () => {
	await show();
	expect(document.querySelectorAll("[data-part]")).toHaveLength(0);
});

describe("running commands", () => {
	it("that could not be read keep saying so while the next read is under way", async () => {
		let release = () => {};
		let reads = 0;
		const app = await renderWithApp(
			line({}, async () => {}),
			{
				queryClient: new QueryClient({
					defaultOptions: { queries: { retry: false } },
				}),
				api: {
					"threads.commands": async () => {
						reads++;
						if (reads > 1)
							await new Promise<void>((done) => {
								release = done;
							});
						throw new Error("down");
					},
				},
			},
		);
		await settle();
		const says = () => chip("commands")?.getAttribute("aria-label");
		expect(says()).toBe("Running commands didn't load");
		await act(async () => {
			void app.queryClient.refetchQueries();
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(reads).toBe(2);
		expect(says()).toBe("Running commands didn't load");
		await act(async () => release());
	});

	it("show the newest and count the others; the press gives each whole, with its reason", async () => {
		await show(
			{},
			{
				commands: [
					command("c1", "pnpm dev"),
					command("c2", "pnpm test --watch"),
				],
			},
		);
		expect(chip("commands")?.getAttribute("aria-label")).toBe(
			"2 running commands. Newest: pnpm test --watch",
		);
		await press(chip("commands"));
		expect(
			[...document.querySelectorAll("li")].map((l) => [
				l.querySelector("code")?.textContent,
				l.lastElementChild?.textContent,
			]),
		).toEqual([
			["pnpm test --watch", "Why c2 runs"],
			["pnpm dev", "Why c1 runs"],
		]);
	});

	it("end from Stop, once confirmed; the line draws nothing while the question loads", async () => {
		const app = await show(
			{},
			{ commands: [command("c1", "pnpm test --watch")] },
		);
		await press(chip("commands"));
		const drawn: Node[] = [];
		const watch = new MutationObserver((all) => {
			for (const m of all) drawn.push(...m.addedNodes);
		});
		watch.observe(app.container, { childList: true, subtree: true });
		await press(chip("command-stop"));
		watch.disconnect();
		expect(drawn).toEqual([]);
		expect(written).toEqual([]);
		await press(button("Stop command"));
		expect(written).toEqual([
			["threads.stopCommand", { id: "t1", commandId: "c1" }],
		]);
	});
});

describe("watched pull requests", () => {
	it("are counted; a press lists the open ones, and each eye switches its own", async () => {
		await show({
			pulls: [
				pull(4, true),
				pull(5, false),
				pull(6, true, { state: "merged" }),
			],
		});
		expect(chip("watches")?.textContent).toBe("1");
		await press(chip("watches"));
		expect(
			[...document.querySelectorAll('[data-testid="over-watch"]')].map((e) => [
				e.getAttribute("aria-label"),
				e.getAttribute("aria-pressed"),
			]),
		).toEqual([
			["Watch #4", "true"],
			["Watch #5", "false"],
		]);
		await press(button("Watch #5"));
		await press(button("Watch #4"));
		expect(written).toEqual([
			["threads.watchPullRequest", { id: "t1", prId: "pr-5" }],
			["threads.unwatchPullRequest", { id: "t1", prId: "pr-4" }],
		]);
	});

	it("open in the panel from the list", async () => {
		await show({ pulls: [pull(4, true)] });
		await press(chip("watches"));
		await press(document.querySelector("li button"));
		expect(openPr).toHaveBeenCalledExactlyOnceWith("pr-4");
	});
});

it("counts what is done of the plan, and opens it", async () => {
	await show({
		plan: [
			{ content: "Find the slow query", status: "completed", priority: "high" },
			{ content: "Restore the index", status: "pending", priority: "high" },
		] as OverLineProps["plan"],
	});
	expect(chip("plan")?.getAttribute("aria-label")).toBe("Plan, 1 of 2 done");
	await press(chip("plan"));
	expect(document.body.textContent).toContain("Restore the index");
});

describe("tools that did not connect", () => {
	const none = { toolConnections: { first: false } };

	it("offer Reconnect, which starts one turn however often it is pressed", async () => {
		let sent = () => {};
		const send = vi.fn(
			(_text: string) => new Promise<void>((done) => (sent = done)),
		);
		await show(none, { send });
		expect(chip("tools")?.textContent).toBe("Tools not connected Reconnect");
		await press(chip("tools"));
		await press(chip("tools"));
		expect(send.mock.calls).toEqual([
			[
				"PrismaLens's tools did not connect in your last turn. Check that you can use them now, then carry on.",
			],
		]);
		expect(chip("tools")?.getAttribute("aria-disabled")).toBe("true");
		await act(async () => sent());
		expect(chip("tools")?.getAttribute("aria-disabled")).toBeNull();
	});

	it("are not named while a turn runs, nor once one connection reached the agent", async () => {
		await show({ ...none, live: true });
		expect(chip("tools")).toBeNull();
		await show({ toolConnections: { first: false, "follow-up": true } });
		expect(chip("tools")).toBeNull();
	});
});
