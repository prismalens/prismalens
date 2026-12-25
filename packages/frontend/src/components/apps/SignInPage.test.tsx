// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SignInView } from "@prismalens/contracts";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ApiMap, renderWithAppSync } from "@/test/render";
import {
	api,
	buttons,
	click,
	find,
	get,
	refuseAllow,
	request,
	text,
} from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { SignInPage } from "./SignInPage";

afterEach(() => {
	vi.useRealTimers();
});

const answer: SignInView = {
	view: "answer",
	request: request({
		needsCode: true,
		through: "localhost:6474",
		returnsTo: "127.0.0.1:52000",
	}),
};
const wait: SignInView = {
	view: "wait",
	name: "Field Kit",
	kind: "other",
	code: "012345",
	expiresAt: "2026-10-12T10:05:00Z",
};
const goOn = (allowed: boolean): SignInView => ({
	view: "continue",
	name: "Field Kit",
	kind: "other",
	allowed,
	continueTo: "/oauth/continue/abc?state=1",
});
const connected: SignInView = {
	view: "connected",
	name: "Field Kit",
	kind: "other",
};
const ended: SignInView = { view: "ended" };

async function open(view: SignInView, routes: ApiMap = {}) {
	const leave = vi.fn();
	const app = renderWithAppSync(
		<SignInPage address="local" id="req-1" leave={leave} />,
		{ api: api({ "toolClients.signIn": view, ...routes }) },
	);
	await waitForUi(() => void get("sign-in-page").firstElementChild);
	const title = () => document.body.querySelector("h1")?.textContent;
	return { app, leave, title };
}

it("asks the owner to allow the app, saying where it came through and returns to, with no code field", async () => {
	const { title } = await open(answer);
	await waitForUi(() => expect(title()).toBe("Allow Field Kit?"));
	expect(text("sign-in-page")).toContain(
		"Only if you just started this, through localhost:6474. Its sign-in goes back to 127.0.0.1:52000.",
	);
	expect(get("app-allow").textContent).toBe("Allow");
	expect(find("app-code")).toBeNull();
	expect((get("app-allow") as HTMLButtonElement).disabled).toBe(false);
});

it("says to press Allow again when the server refuses it for want of a code", async () => {
	vi.useFakeTimers({ toFake: ["performance"] });
	await open(answer);
	await waitForUi(() => void get("app-allow"));
	refuseAllow({ reason: "code_needed", triesLeft: 5 });
	vi.advanceTimersByTime(501);
	await click(get("app-allow"));
	await waitForUi(() =>
		expect(get("app-answer").querySelector('[role="alert"]')?.textContent).toBe(
			"Not allowed yet. Press Allow again.",
		),
	);
});

it("shows another browser the code in two halves, with no Allow and no projects read", async () => {
	const { app, title } = await open(wait);
	await waitForUi(() => expect(text("sign-in-code")).toBe("Code012 345"));
	expect(title()).toBe("Allow Field Kit?");
	expect(find("app-allow")).toBeNull();
	expect(buttons()).toEqual([]);
	expect(app.calls).not.toContain("repositories.list");
});

it.each([
	[true, "Field Kit is allowed"],
	[false, "Field Kit is refused"],
])(
	"leaves once for the answer's address when allowed is %s",
	async (allowed, heading) => {
		vi.useFakeTimers();
		const leave = vi.fn();
		const app = renderWithAppSync(
			<SignInPage address="local" id="req-1" leave={leave} />,
			{ api: api({ "toolClients.signIn": goOn(allowed) }) },
		);
		await act(() => vi.advanceTimersByTimeAsync(100));
		expect(document.body.querySelector("h1")?.textContent).toBe(heading);
		await act(() => vi.advanceTimersByTimeAsync(2000));
		await act(() => vi.advanceTimersByTimeAsync(2000));
		expect(app.calls.filter((c) => c === "toolClients.signIn")).toHaveLength(3);
		expect(leave.mock.calls).toEqual([["/oauth/continue/abc?state=1"]]);
	},
);

/** Answers every later read of the sign-in with this error, in the server's shape. */
function failSignIn(status: number, code: string) {
	const answered = globalThis.fetch;
	const failed: string[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		if (!url.includes("/tool-clients/sign-in/")) return answered(input, init);
		failed.push(url);
		return new Response(
			JSON.stringify({ defined: false, code, status, message: code }),
			{ status, headers: { "Content-Type": "application/json" } },
		);
	}) as typeof fetch;
	return failed;
}

describe("a read that fails", () => {
	async function start(view: SignInView) {
		vi.useFakeTimers();
		const app = renderWithAppSync(null, {
			api: api({ "toolClients.signIn": view }),
		});
		const draw = () =>
			app.rerenderSync(
				<SignInPage address="local" id="req-1" leave={vi.fn()} />,
			);
		const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
		const title = () => document.body.querySelector("h1")?.textContent;
		return { draw, wait, title };
	}

	it("says the request ended when the first read finds no route, and stops asking", async () => {
		const page = await start(wait);
		const reads = failSignIn(404, "NOT_FOUND");
		page.draw();
		await page.wait(100);
		expect(page.title()).toBe("This request ended");
		expect(text("sign-in-page")).toBe("Start again from the app.");
		await page.wait(6000);
		expect(reads).toHaveLength(1);
	});

	it("says the request ended when the route goes while the code shows, and stops asking", async () => {
		const page = await start(wait);
		page.draw();
		await page.wait(100);
		expect(text("sign-in-code")).toBe("Code012 345");
		const reads = failSignIn(404, "NOT_FOUND");
		await page.wait(2000);
		expect(page.title()).toBe("This request ended");
		expect(text("sign-in-page")).toBe("Start again from the app.");
		expect(find("sign-in-code")).toBeNull();
		await page.wait(6000);
		expect(reads).toHaveLength(1);
	});

	it("says it could not read the request on a 500, not that it ended", async () => {
		const page = await start(wait);
		failSignIn(500, "INTERNAL_SERVER_ERROR");
		page.draw();
		await page.wait(100);
		expect(text("sign-in-page")).toContain("Could not read this request");
		expect(page.title()).not.toBe("This request ended");
	});
});

describe("asking again", () => {
	/** Reads of the page so far, at each mark in time. */
	async function reads(view: SignInView) {
		vi.useFakeTimers();
		const app = renderWithAppSync(
			<SignInPage address="local" id="req-1" leave={vi.fn()} />,
			{ api: api({ "toolClients.signIn": view }) },
		);
		const count = () =>
			app.calls.filter((c) => c === "toolClients.signIn").length;
		const at: number[] = [];
		for (const ms of [100, 1800, 200, 2000]) {
			await act(() => vi.advanceTimersByTimeAsync(ms));
			at.push(count());
		}
		return at;
	}

	it.each([
		["answer", answer],
		["wait", wait],
		["continue", goOn(true)],
	])("happens every 2 s in %s", async (_, view) => {
		expect(await reads(view)).toEqual([1, 1, 2, 3]);
	});

	it.each([
		["connected", connected, "You can close this tab."],
		["ended", ended, "Start again from the app."],
	])("stops in %s", async (_, view, line) => {
		expect(await reads(view)).toEqual([1, 1, 1, 1]);
		expect(text("sign-in-page")).toBe(line);
	});
});
