// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
import type { HarnessStatus } from "@prismalens/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ModeChip } from "./AgentPicker";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const claude = {
	id: "claude-code",
	label: "Claude Code",
	installed: true,
	runnable: true,
	localDefault: { permission: null },
	checked: {
		at: "",
		outcome: "answers-acp",
		detail: "",
		version: null,
		companionVersion: null,
		servedModel: null,
		effort: null,
		modes: [
			{ id: "default", name: "default" },
			{ id: "bypassPermissions", name: "bypassPermissions" },
		],
		efforts: [],
		images: true,
		sandbox: null,
	},
} as unknown as HarnessStatus;

const find = (testId: string) =>
	vi.waitFor(() => {
		const el = document.body.querySelector(`[data-testid="${testId}"]`);
		if (!el) throw new Error(`no ${testId}`);
		return el as HTMLElement;
	});

afterEach(() => {
	document.body.innerHTML = "";
});

it("stores Ask always when the person picks it on a chip showing Auto-accept edits lowered to Ask always", async () => {
	const onPick = vi.fn();
	const host = document.createElement("div");
	document.body.append(host);
	await act(async () =>
		createRoot(host).render(
			<ModeChip
				harness={claude}
				level="auto-edits"
				onPick={onPick}
				testId="chip"
			/>,
		),
	);
	await act(async () => (await find("chip")).click());
	await act(async () => (await find("access-mode-default")).click());
	expect(onPick).toHaveBeenCalledWith({
		accessLevel: "supervised",
		agentMode: null,
	});
});
