// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalStore } from "@/lib/terminal/store";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { ProjectIdentity } from "./ProjectIdentity";

const ID = "00000000-0000-4000-8000-000000000001";

/** Its own loop: `vi.waitFor` giving up mid-`act` leaves React unable to draw in later tests. */
async function until(check: () => void) {
	const deadline = performance.now() + 4000;
	for (;;) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 5));
		});
		try {
			return check();
		} catch (error) {
			if (performance.now() > deadline) throw error;
		}
	}
}

/** Waits until no request has been in flight for several turns, so each answer is drawn. */
async function idle(client: { isFetching(): number }) {
	for (let quiet = 0; quiet < 5; ) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
		quiet = client.isFetching() ? 0 : quiet + 1;
	}
}

async function identity({
	host = true,
	sourceKind = "folder" as "folder" | "url",
	gone = false,
	refusal = null as string | null,
	hold = null as Promise<void> | null,
	available = true as boolean | (() => unknown),
} = {}) {
	const renamed: unknown[] = [];
	const opened: string[] = [];
	const app = await renderWithApp(
		<ProjectIdentity
			project={{ id: ID, fullName: "shop", url: "C:/work/shop", sourceKind }}
			gone={gone}
		/>,
		{
			api: {
				"operator.whoami": {
					via: "local",
					scopes: host ? ["admin:access"] : [],
					reason: null,
				},
				"projectSettings.rename": async ({ params, body }: ApiRequest) => {
					renamed.push({ id: params.id, body });
					await hold;
					if (refusal) throw new Error(refusal);
					return { name: (body as { name: string }).name };
				},
				"terminal.availability":
					typeof available === "function"
						? available
						: available
							? { available: true }
							: { available: false, reason: "not-host" },
				"projectSettings.openFolder": ({ params }: ApiRequest) => {
					opened.push(params.id);
					return { opened: true };
				},
			},
		},
	);
	await idle(app.queryClient);
	const byId = (id: string) =>
		app.container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
	const input = app.container.querySelector<HTMLInputElement>(
		'[aria-label="Project name"]',
	) as HTMLInputElement;
	const type = (value: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
	const click = async (id: string) => {
		const el = byId(id);
		if (!el) throw new Error(`no ${id}`);
		await act(async () => el.click());
	};
	const settled = () =>
		until(() => expect(app.queryClient.isMutating()).toBe(0));
	return { ...app, renamed, opened, byId, input, type, click, settled };
}

describe("renaming a project", () => {
	it("shows Save only once the name differs", async () => {
		const p = await identity();
		expect(p.byId("project-setting-name-save")).toBeNull();
		await p.type("shop ");
		expect(p.byId("project-setting-name-save")).toBeNull();
		await p.type("store");
		expect(p.byId("project-setting-name-save")?.textContent).toBe("Save");
	});

	it("disables Save on a blank name and sends nothing", async () => {
		const p = await identity();
		await p.type("   ");
		expect(p.byId("project-setting-name-save")?.disabled).toBe(true);
		await p.click("project-setting-name-save");
		expect(p.renamed).toStrictEqual([]);
	});

	it("sends the trimmed name to the project", async () => {
		const p = await identity();
		await p.type("  store  ");
		await p.click("project-setting-name-save");
		await p.settled();
		expect(p.renamed).toStrictEqual([{ id: ID, body: { name: "store" } }]);
	});

	it("keeps a name typed while the rename before it was saving", async () => {
		let release = () => {};
		const p = await identity({ hold: new Promise<void>((r) => (release = r)) });
		await p.type("store");
		await p.click("project-setting-name-save");
		await until(() => expect(p.renamed).toHaveLength(1));
		await p.type("warehouse");
		release();
		await p.settled();
		expect([
			p.input.value,
			p.byId("project-setting-name-save")?.textContent,
		]).toEqual(["warehouse", "Save"]);
	});

	it("keeps the typed name and shows the message when refused", async () => {
		const p = await identity({ refusal: "Another project has that name." });
		await p.type("store");
		await p.click("project-setting-name-save");
		await until(() =>
			expect(p.container.querySelector('[role="alert"]')?.textContent).toBe(
				"Another project has that name.",
			),
		);
		expect(p.input.value).toBe("store");
	});
});

describe("Open folder", () => {
	it("asks the host to open the project's folder", async () => {
		const p = await identity();
		expect(p.byId("project-open-folder")?.textContent).toBe("Open folder");
		await p.click("project-open-folder");
		await p.settled();
		expect(p.opened).toEqual([ID]);
	});

	it.each([
		["a device that is not the host", { host: false }],
		["a git URL project", { sourceKind: "url" as const }],
		["a folder that is gone", { gone: true }],
	])("is not offered for %s", async (_, over) => {
		const p = await identity(over);
		expect(p.input.value).toBe("shop");
		expect(p.byId("project-open-folder")).toBeNull();
	});
});

describe("Open terminal", () => {
	let release = () => {};
	beforeEach(() => {
		release = terminalStore.registerHost();
	});
	// The page is still drawn here, and it reads the store.
	afterEach(() =>
		act(async () => {
			release();
			for (const tab of terminalStore.get().tabs)
				terminalStore.closeTab(tab.id);
		}),
	);

	it("is offered for a folder on this machine when the panel is there", async () => {
		const p = await identity();
		expect(p.byId("project-open-terminal")?.textContent).toBe("Open terminal");
	});

	it("is not offered when no terminal panel is hosted", async () => {
		release();
		const p = await identity();
		expect(p.input.value).toBe("shop");
		expect(p.byId("project-open-terminal")).toBeNull();
	});

	it("says when it couldn't check for a terminal, and Retry brings Open terminal", async () => {
		let down = true;
		const p = await identity({
			available: () => {
				if (down) throw new Error("dropped");
				return { available: true };
			},
		});
		const problem = p.container.querySelector('[data-testid="state-problem"]');
		expect(problem?.textContent).toBe("Couldn't check for a terminal.Retry");
		expect(p.byId("project-open-terminal")).toBeNull();
		down = false;
		await act(async () => problem?.querySelector("button")?.click());
		await until(() =>
			expect(p.byId("project-open-terminal")?.textContent).toBe(
				"Open terminal",
			),
		);
	});

	it.each([
		["a terminal this device may not open", { available: false }],
		["a project with no folder", { sourceKind: "url" as const }],
		["a folder that is gone", { gone: true }],
	])("is not offered for %s", async (_, over) => {
		const p = await identity(over);
		expect(p.input.value).toBe("shop");
		expect(p.byId("project-open-terminal")).toBeNull();
	});

	it("asks the terminal for this project when pressed", async () => {
		const asked = vi.fn();
		const off = terminalStore.onOpenRequest(asked);
		const p = await identity();
		await p.click("project-open-terminal");
		off();
		expect(terminalStore.get().tabs.map((t) => t.place)).toEqual([
			{ project: ID },
		]);
		expect(asked).toHaveBeenCalledTimes(1);
	});
});
