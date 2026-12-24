// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SharedSet } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { SharedInstructions } from "./SharedInstructions";

const HARNESSES = [
	{ id: "claude-code", label: "Claude Code", installed: true },
	{ id: "codex", label: "Codex", installed: true },
	{ id: "opencode", label: "OpenCode", installed: true },
];
const base: SharedSet = {
	decided: "shared",
	instructions: "Prefer read-only commands.",
	instructionsFor: ["claude-code"],
	revision: "r1",
	unreadable: false,
	signIn: false,
	servers: [],
};
const UPDATE = "settings.agentSetup.updateSharedSet";

const tid = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 200 && !ready(); i++) await settle();
	if (!ready()) throw new Error(`never ready: ${ready}`);
};
const area = () => tid("shared-instructions-input") as HTMLTextAreaElement;
const saveButton = () => tid("shared-instructions-save") as HTMLButtonElement;
const switchFor = (id: string) =>
	tid(`shared-instructions-agent-${id}`)?.querySelector<HTMLButtonElement>(
		"[role=switch]",
	);
const press = async (el: HTMLElement | null | undefined) => {
	if (!el) throw new Error("nothing to press");
	await act(async () => el.click());
	await settle();
};
const type = (value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(area(), value);
		area().dispatchEvent(new Event("input", { bubbles: true }));
	});

async function page(set: () => SharedSet, api: ApiMap = {}) {
	const app = await renderWithApp(<SharedInstructions />, {
		api: {
			"settings.harnesses.getHarnesses": {
				harnesses: HARNESSES,
				instances: [],
				selection: { harness: null },
			},
			"settings.agentSetup.sharedSet": set,
			...api,
		},
	});
	await until(() => switchFor("opencode") != null);
	return app;
}

describe("shared instructions", () => {
	it("shows the hint, the saved text and who gets it, under the old anchor", async () => {
		await page(() => base);
		expect(tid("agent-shared-set")?.textContent).toContain(
			"Shared instructions",
		);
		expect(area().value).toBe("Prefer read-only commands.");
		expect(
			["claude-code", "codex", "opencode"].map((id) =>
				switchFor(id)?.getAttribute("aria-checked"),
			),
		).toEqual(["true", "false", "false"]);
		expect(saveButton().disabled).toBe(true);
	});

	it("keeps the typed instructions when saving fails, and shows why", async () => {
		const sent: unknown[] = [];
		await page(() => base, {
			[UPDATE]: (req: ApiRequest) => {
				sent.push(req.body);
				throw new Error("Save failed");
			},
		});
		await type("Cite the runbook.");
		await press(saveButton());
		await until(() => tid("shared-instructions-error") !== null);
		expect([
			sent,
			area().value,
			tid("shared-instructions-error")?.textContent,
		]).toEqual([
			[{ instructions: "Cite the runbook." }],
			"Cite the runbook.",
			"Save failed",
		]);
	});

	it("keeps instructions typed while a save is pending once that save lands", async () => {
		let saved = base;
		let land: () => void = () => {};
		const held = new Promise<void>((r) => {
			land = r;
		});
		await page(() => saved, {
			[UPDATE]: async () => {
				await held;
				saved = { ...base, instructions: "Text A." };
				return saved;
			},
		});
		await type("Text A.");
		await press(saveButton());
		await type("Text B.");
		await act(async () => land());
		await settle();
		await settle();
		expect(area().value).toBe("Text B.");
		expect(saveButton().disabled).toBe(false);
	});

	it("keeps every quick press on the agents' switches", async () => {
		const sent: unknown[] = [];
		let land: () => void = () => {};
		const held = new Promise<void>((r) => {
			land = r;
		});
		await page(() => base, {
			[UPDATE]: async (req: ApiRequest) => {
				sent.push(req.body);
				await held;
				return base;
			},
		});
		await press(switchFor("codex"));
		await press(switchFor("opencode"));
		expect(sent).toEqual([
			{ instructionsFor: ["claude-code", "codex"] },
			{ instructionsFor: ["claude-code", "codex", "opencode"] },
		]);
		await act(async () => land());
	});

	it("keeps the stored text visible and offers no edit, Save or switch when the set can't be read", async () => {
		await page(() => ({ ...base, unreadable: true }));
		expect([area().value, area().readOnly, saveButton().disabled]).toEqual([
			"Prefer read-only commands.",
			true,
			true,
		]);
		expect(
			["claude-code", "codex", "opencode"].map((id) => switchFor(id)?.disabled),
		).toEqual([true, true, true]);
	});

	it("disables Save when the set becomes unreadable with unsaved instructions", async () => {
		let unreadable = false;
		const app = await page(() => ({ ...base, unreadable }));
		await type("Cite the runbook.");
		expect(saveButton().disabled).toBe(false);
		unreadable = true;
		await act(async () => {
			await app.queryClient.refetchQueries();
		});
		await settle();
		expect([area().value, saveButton().disabled]).toEqual([
			"Cite the runbook.",
			true,
		]);
	});
});
