// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import type { Whoami } from "@prismalens/wire";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pairingName } from "@/lib/device-name";
import {
	type ApiRequest,
	type RenderedApp,
	renderWithApp,
} from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Route } from "./pair";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => navigate,
}));

const Page = Route.options.component as () => React.ReactNode;

const TOKEN = `${"Ab3-_".repeat(8)}xyz`;
const LINK = `https://another-name.example:8443/pair#${TOKEN}`;
const PAIRED = {
	device: { id: "d1", name: "This phone" },
	deviceKey: "device-key-1",
};

type Reason = "used" | "expired" | "invalid";

/** The server's refusal of a link, as `pairing.controller.ts` sends it. */
const refusal = (reason: Reason) =>
	new ORPCError("BAD_REQUEST", {
		message: `The link is ${reason}.`,
		data: { reason },
	});

interface Setup {
	whoami?: Whoami;
	redeem?: () => unknown;
	/** Every redeem is refused with this. */
	refuse?: Reason;
}

/** The page over a fake API; `sent` holds each redeem's address and body. */
async function open({ whoami, redeem, refuse }: Setup = {}) {
	const sent: { url?: string; body: unknown }[] = [];
	const urls: string[] = [];
	const app = await renderWithApp(<Page />, {
		api: {
			"operator.whoami": whoami ?? { via: null, scopes: [] },
			"pairing.redeem": ({ body }: ApiRequest) => {
				sent.push({ url: urls.at(-1), body });
				if (refuse) throw refusal(refuse);
				return redeem ? redeem() : PAIRED;
			},
		},
	});
	const answer = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		urls.push(url);
		return answer(input, init);
	}) as typeof fetch;
	return { app, sent };
}

const byId = <T extends Element = HTMLElement>(app: RenderedApp, id: string) =>
	app.container.querySelector<T>(`[data-testid="${id}"]`);
const heading = (app: RenderedApp) =>
	app.container.querySelector("h1")?.textContent;
const field = (app: RenderedApp) =>
	byId<HTMLInputElement>(app, "pair-paste-input") as HTMLInputElement;
const button = (app: RenderedApp) =>
	byId(app, "pair-paste")?.querySelector("button") as HTMLButtonElement;
const wrong = (app: RenderedApp) =>
	byId(app, "pair-paste")?.querySelector<HTMLElement>('[role="alert"]') ?? null;
/** The paste field and the two ways to get a link, in the order the page draws them. */
const blocks = (app: RenderedApp) =>
	Array.from(
		app.container.querySelectorAll(
			'[data-testid="pair-paste"], [data-testid="pair-get-new"]',
		),
		(el) => el.getAttribute("data-testid"),
	);

async function type(app: RenderedApp, text: string) {
	const input = field(app);
	const set = Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set as (value: string) => void;
	await act(async () => {
		set.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

async function paste(app: RenderedApp, text: string) {
	const event = new Event("paste", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "clipboardData", {
		value: { getData: () => text },
	});
	await act(async () => {
		field(app).dispatchEvent(event);
	});
}

const press = (app: RenderedApp) => act(async () => button(app).click());

const stored = (storage: Storage) =>
	Array.from({ length: storage.length }, (_, i) => {
		const key = storage.key(i) as string;
		return [key, storage.getItem(key)];
	});

const body = async () => ({
	token: TOKEN,
	name: await pairingName(navigator),
});
const redeemAddress = () => `${window.location.origin}/api/pairing/redeem`;

beforeEach(() => {
	navigate.mockClear();
	localStorage.clear();
	sessionStorage.clear();
	window.history.replaceState(null, "", "/pair");
});

describe("the paste field on /pair", () => {
	it.each([
		["Nothing to pair", null],
		["Device revoked", "revoked"],
	] as const)("shows above Get a new one on %s", async (title, reason) => {
		const { app } = await open({
			whoami: { via: null, scopes: [], ...(reason && { reason }) },
		});
		await waitForUi(() => expect(heading(app)).toBe(title));
		expect(blocks(app)).toEqual(["pair-paste", "pair-get-new"]);
		expect(app.container.querySelector("label")?.textContent).toBe(
			"Paste a pairing link",
		);
		expect(field(app).labels?.[0]?.textContent).toBe("Paste a pairing link");
		expect(button(app).textContent).toBe("Pair");
	});

	it.each([
		["used", "This link has been used."],
		["expired", "This link has expired."],
		["invalid", "This link is not valid."],
	] as const)(
		"shows empty above Get a new one after a %s link",
		async (reason, title) => {
			window.history.replaceState(null, "", `/pair#${TOKEN}`);
			const { app } = await open({ refuse: reason });
			await waitForUi(() => expect(heading(app)).toBe(title));
			expect(byId(app, "pair-problem")?.textContent).toBe(
				"A pairing link works once, for 15 minutes.",
			);
			expect(blocks(app)).toEqual(["pair-paste", "pair-get-new"]);
			expect(field(app).value).toBe("");
		},
	);

	it("is not shown while a link is being redeemed", async () => {
		const { app, sent } = await open({ redeem: () => new Promise(() => {}) });
		await paste(app, LINK);
		await waitForUi(() => expect(sent).toHaveLength(1));
		expect(heading(app)).toBe("Pairing this device");
		expect(byId(app, "pair-paste")).toBeNull();
	});
});

describe("a pasted or typed link", () => {
	it("redeems a pasted link with another host name at once, at this page's own address, and lands in the app", async () => {
		const opened = vi.spyOn(window, "open");
		const { app, sent } = await open();
		await paste(app, LINK);
		await waitForUi(() => expect(navigate.mock.calls).toEqual([[{ to: "/" }]]));
		expect(sent).toEqual([{ url: redeemAddress(), body: await body() }]);
		expect(opened).not.toHaveBeenCalled();
		expect(window.location.href).toBe(`${window.location.origin}/pair`);
		opened.mockRestore();
	});

	it.each([
		["a whole link", `  ${LINK} \t`],
		["a token alone", `  ${TOKEN} \t`],
	])("sends %s that was typed once Pair is pressed", async (_, text) => {
		const { app, sent } = await open();
		await type(app, text);
		expect(sent).toEqual([]);
		await press(app);
		await waitForUi(() => expect(navigate.mock.calls).toEqual([[{ to: "/" }]]));
		expect(sent).toEqual([{ url: redeemAddress(), body: await body() }]);
	});

	it("disables Pair while the field is empty", async () => {
		const { app } = await open();
		expect(button(app).disabled).toBe(true);
		await type(app, "   ");
		expect(button(app).disabled).toBe(true);
		await type(app, "a");
		expect(button(app).disabled).toBe(false);
		await type(app, "");
		expect(button(app).disabled).toBe(true);
	});

	it.each(["hello", "https://example.com/docs#section"])(
		"says %s is not a pairing link under the field, sends nothing, and drops the message on a change",
		async (text) => {
			const { app, sent } = await open();
			await type(app, text);
			await press(app);
			const message = wrong(app) as HTMLElement;
			expect(message.textContent).toBe("That isn't a pairing link.");
			expect(
				field(app).compareDocumentPosition(message) &
					Node.DOCUMENT_POSITION_FOLLOWING,
			).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
			expect(field(app).getAttribute("aria-describedby")).toBe(message.id);
			expect(sent).toEqual([]);
			await type(app, `${text}x`);
			expect(wrong(app)).toBeNull();
		},
	);
});

describe("after a failed link", () => {
	it("says a pasted link has been used and leaves the field there, empty", async () => {
		const { app, sent } = await open({ refuse: "used" });
		await paste(app, LINK);
		await waitForUi(() =>
			expect(heading(app)).toBe("This link has been used."),
		);
		expect(field(app).value).toBe("");
		expect(sent).toHaveLength(1);
		expect(navigate).not.toHaveBeenCalled();
	});

	it("tries the same link again after a failure that was not the link's own", async () => {
		let failures = 1;
		const { app, sent } = await open({
			redeem: () => {
				if (failures-- > 0) throw new Error("The database is busy.");
				return PAIRED;
			},
		});
		await paste(app, LINK);
		await waitForUi(() => expect(heading(app)).toBe("Could not pair"));
		await paste(app, LINK);
		await waitForUi(() => expect(navigate.mock.calls).toEqual([[{ to: "/" }]]));
		const one = { url: redeemAddress(), body: await body() };
		expect(sent).toEqual([one, one]);
	});
});

describe("the token", () => {
	it("stays out of browser storage and the address bar on success", async () => {
		window.history.replaceState(null, "", `/pair#${TOKEN}`);
		await open({
			redeem: () => ({ ...PAIRED, terminalKey: "terminal-key-1" }),
		});
		await waitForUi(() => expect(navigate.mock.calls).toEqual([[{ to: "/" }]]));
		expect(stored(localStorage)).toEqual([
			["prismalens.device.key", "device-key-1"],
			["prismalens.terminal.key", "terminal-key-1"],
		]);
		expect(stored(sessionStorage)).toEqual([]);
		expect(window.location.href).toBe(`${window.location.origin}/pair`);
	});

	it("stays out of browser storage and the address bar after a pasted link is refused", async () => {
		const { app } = await open({ refuse: "used" });
		await paste(app, LINK);
		await waitForUi(() =>
			expect(heading(app)).toBe("This link has been used."),
		);
		expect(stored(localStorage)).toEqual([]);
		expect(stored(sessionStorage)).toEqual([]);
		expect(window.location.href).toBe(`${window.location.origin}/pair`);
	});
});
