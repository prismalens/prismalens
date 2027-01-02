// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LoginHarness } from "./agent-choice";
import { useModelFacts } from "./use-model-facts";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@/lib/api/hooks", () => ({ useCheckHarness: () => ({ mutate }) }));

let root: Root;
beforeEach(() => {
	mutate.mockReset();
	root = createRoot(document.createElement("div"));
});
afterEach(() => act(async () => root.unmount()));

const agent = (over: object = {}) =>
	({
		id: "claude-code",
		label: "Claude Code",
		checked: { outcome: "answers-acp" },
		...over,
	}) as unknown as LoginHarness;
function Asks(p: { harness: LoginHarness; model: string; when: boolean }) {
	useModelFacts(p.harness, p.model, p.when);
	return null;
}
const draw = (harness: LoginHarness, model: string, when = true) =>
	act(async () =>
		root.render(<Asks harness={harness} model={model} when={when} />),
	);

// The hook remembers what this page asked, so each test names a model of its own.
it("asks once in the background for a model no check has read, again for another sign-in", async () => {
	await draw(agent(), "nova-1");
	await draw(agent(), "nova-2");
	await draw(agent(), "nova-1");
	await draw(agent({ agentInstance: "work" }), "nova-1");
	expect(mutate.mock.calls).toEqual([
		[{ id: "claude-code", model: "nova-1", background: true }],
		[{ id: "claude-code", model: "nova-2", background: true }],
		[
			{
				id: "claude-code",
				model: "nova-1",
				background: true,
				agentInstance: "work",
			},
		],
	]);
});

it("asks again for a model whose reading an agent's change made out of date", async () => {
	const read = agent({
		modelFacts: { "nova-4": { efforts: null, speed: null } },
	});
	await draw(agent(), "nova-4");
	await draw(read, "nova-4");
	expect(mutate).toHaveBeenCalledTimes(1);
	await draw(agent(), "nova-4");
	expect(mutate.mock.calls).toEqual([
		[{ id: "claude-code", model: "nova-4", background: true }],
		[{ id: "claude-code", model: "nova-4", background: true }],
	]);
});

it.each([
	["the panel is closed", agent(), "nova-3", false],
	["no model is picked", agent(), "", true],
	[
		"the agent's own check failed",
		agent({ checked: { outcome: "failed" } }),
		"nova-3",
		true,
	],
	[
		"a check already read the model",
		agent({ modelFacts: { "nova-3": { efforts: null, speed: null } } }),
		"nova-3",
		true,
	],
	[
		"the agent has no background check",
		agent({ id: "cursor" }),
		"nova-3",
		true,
	],
])("asks nothing while %s", async (_case, harness, model, when) => {
	await draw(harness, model, when);
	expect(mutate).not.toHaveBeenCalled();
});
