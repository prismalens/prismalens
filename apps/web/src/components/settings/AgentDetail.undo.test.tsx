// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Confirmation } from "@/lib/feedback";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ModelsSection, RuntimeFields } from "./AgentDetail";

const toasts = vi.hoisted((): Confirmation[] => []);
vi.mock("@/lib/feedback", async (original) => ({
	...(await original<typeof import("@/lib/feedback")>()),
	confirmed: (c: Confirmation) => toasts.push(c),
}));
beforeEach(() => {
	toasts.length = 0;
});

const agent = (over: object = {}) => ({
	id: "claude-code",
	label: "Claude Code",
	binary: "claude",
	installed: true,
	runnable: true,
	tested: null,
	install: "",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: { source: "harness", asOf: "", entries: [] },
	checked: null,
	...over,
});

async function show(
	ui: React.ReactElement,
	on: ReturnType<typeof agent>,
	saved: Record<string, unknown>,
) {
	const sent: unknown[] = [];
	let settings: Record<string, unknown> = {
		harness: "claude-code",
		canEditRuntime: true,
		...saved,
	};
	await renderWithApp(ui, {
		api: {
			"settings.harnesses.getHarnesses": {
				harnesses: [on],
				instances: [],
				selection: { harness: "claude-code" },
			},
			"settings.harnesses.getSettings": () => settings,
			"settings.harnesses.updateSettings": (req: ApiRequest) => {
				const patch = req.body as Record<string, unknown>;
				sent.push(patch);
				settings = { ...settings, ...patch };
				return settings;
			},
		},
	});
	return sent;
}

const press = async (el: () => HTMLElement | undefined | null) => {
	await waitForUi(() => expect(el()).toBeTruthy());
	await act(async () => el()?.click());
};
const dialog = () => document.querySelector("[role=alertdialog]");
const undo = async () => {
	const action = toasts[0]?.action;
	if (!action || !("onClick" in action)) throw new Error("no Undo offered");
	expect(action.label).toBe("Undo");
	await act(async () => action.onClick());
};

describe("removals that offer Undo", () => {
	it("removes a custom model at once, and Undo puts it back in its place", async () => {
		const options = { id: "gw-b", name: "Gateway B" };
		const sent = await show(
			<ModelsSection agent={agent() as never} />,
			agent(),
			{ customModels: { "claude-code": ["gw-a", options, "gw-c"] } },
		);
		await press(() =>
			document.querySelector<HTMLElement>(
				'[data-testid="agent-model-gw-b"] [data-testid="custom-model-remove"]',
			),
		);
		await waitForUi(() => expect(toasts[0]?.what).toBe("Removed gw-b"));
		expect(dialog()).toBeNull();
		expect(sent).toEqual([
			{ customModels: { "claude-code": ["gw-a", "gw-c"] } },
		]);
		await undo();
		await waitForUi(() =>
			expect(sent[1]).toEqual({
				customModels: { "claude-code": ["gw-a", options, "gw-c"] },
			}),
		);
	});

	it("removes the local agent at once, and Undo saves its command and arguments again", async () => {
		const local = { command: "/bin/acp", args: ["--acp", "a|b"] };
		const on = agent({ id: "local", label: "Local agent" });
		const sent = await show(<RuntimeFields id={"local" as never} />, on, {
			localAgent: local,
		});
		await press(() =>
			[...document.querySelectorAll("button")].find(
				(b) => b.textContent === "Remove local agent",
			),
		);
		await waitForUi(() =>
			expect(toasts[0]?.what).toBe("Removed the local agent"),
		);
		expect(dialog()).toBeNull();
		expect(sent).toEqual([{ localAgent: null }]);
		await undo();
		await waitForUi(() => expect(sent[1]).toEqual({ localAgent: local }));
	});
});
