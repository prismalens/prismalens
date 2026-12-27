// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FolderOpener } from "@/components/kit/folder-opener";
import { sendFeedbackTo } from "@/lib/feedback";
import { terminalStore } from "@/lib/terminal/store";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { useOpenProject } from "./use-open-project";

let release = () => {};
let said: string[];
beforeEach(() => {
	release = terminalStore.registerHost();
	said = [];
	sendFeedbackTo(({ onOpenChange: _, ...t }) => {
		said.push(String(t.title));
		return { id: "t", dismiss: () => {}, update: () => {} };
	});
});
// The probe is still mounted here and reads the store.
afterEach(() =>
	act(() => {
		release();
		for (const tab of terminalStore.get().tabs) terminalStore.closeTab(tab.id);
	}),
);

async function open({
	host = true,
	off = false,
	terminal = true,
	memberId,
	answer = () => ({ opened: true }),
}: {
	host?: boolean;
	off?: boolean;
	terminal?: boolean;
	memberId?: string;
	answer?: () => unknown;
} = {}) {
	const sent: unknown[] = [];
	const saved: unknown[] = [];
	const out = { current: undefined as FolderOpener | undefined };
	function Probe() {
		out.current = useOpenProject("p1", { memberId, off });
		return null;
	}
	const app = await renderWithApp(<Probe />, {
		api: {
			"operator.whoami": {
				via: "local",
				scopes: host ? ["admin:access"] : [],
				reason: null,
			},
			"terminal.availability": terminal
				? { available: true, reason: null }
				: { available: false, reason: "not-host" },
			"settings.editors.list": {
				editors: [
					{ id: "vscode", label: "VS Code", kind: "editor", command: "code" },
				],
			},
			"settings.threadContext.get": { editor: "vscode" },
			"settings.threadContext.update": ({ body }: ApiRequest) => {
				saved.push(body);
				return body;
			},
			"projectSettings.openFolder": ({ params, body }: ApiRequest) => {
				sent.push({ ...params, ...(body as object) });
				return answer();
			},
		},
	});
	await waitForUi(() => expect(app.queryClient.isFetching()).toBe(0));
	return { out, sent, saved };
}

/** The opener once its reads, the device's and the computer's, have landed. */
const ready = async (o: Parameters<typeof open>[0] = {}) => {
	const p = await open(o);
	await waitForUi(() => expect(p.out.current?.current).toBe("vscode"));
	if (o?.terminal !== false)
		await waitForUi(() => expect(p.out.current?.terminal).toBeDefined());
	return p;
};

describe("opening a project's folder", () => {
	it.each([
		["a device that is not the host's session", { host: false }],
		["a project with no folder here", { off: true }],
	])("gives nothing on %s", async (_name, o) => {
		const p = await open(o);
		expect(p.out.current).toBeUndefined();
	});

	it("asks the host to open the project's folder in the saved default", async () => {
		const p = await ready();
		await act(async () => p.out.current?.open());
		await waitForUi(() =>
			expect(p.sent).toEqual([{ id: "p1", editor: "vscode" }]),
		);
		expect(said).toEqual([]);
	});

	it("opens one repository of the project in the app picked", async () => {
		const p = await ready({ memberId: "m2" });
		await act(async () => p.out.current?.openIn("system"));
		await waitForUi(() =>
			expect(p.sent).toEqual([{ id: "p1", memberId: "m2", editor: "system" }]),
		);
		// This session is the owner's, so the pick is the default from now on.
		await waitForUi(() => expect(p.saved).toEqual([{ editor: "system" }]));
	});

	it.each([
		["the project's folder", undefined, { project: "p1" }],
		["that repository's folder", "m2", { project: "p1", member: "m2" }],
	])("opens PrismaLens's terminal in %s", async (_name, memberId, place) => {
		const p = await ready(memberId ? { memberId } : {});
		await act(async () => p.out.current?.terminal?.());
		expect(terminalStore.get().tabs.map((t) => t.place)).toEqual([place]);
		expect(p.sent).toEqual([]);
	});

	it("has no terminal where this device may not open one", async () => {
		const p = await ready({ terminal: false });
		expect(p.out.current?.terminal).toBeUndefined();
	});

	it("has no terminal where no panel is there to show it", async () => {
		release();
		// This device may open one: only the panel is missing.
		const p = await open();
		await waitForUi(() => expect(p.out.current?.current).toBe("vscode"));
		expect(p.out.current?.terminal).toBeUndefined();
	});

	it.each([
		["the host could not start the app", () => ({ opened: false })],
		[
			"the request fails",
			() => {
				throw new Error("down");
			},
		],
	])("says the folder did not open when %s", async (_name, answer) => {
		const p = await ready({ answer });
		await act(async () => p.out.current?.open());
		await waitForUi(() => expect(said).toEqual(["The folder did not open"]));
	});
});
