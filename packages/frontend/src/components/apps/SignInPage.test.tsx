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
