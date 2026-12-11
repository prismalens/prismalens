// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickerList } from "@/components/kit/Picker";
import type { SendEnvelope } from "@/lib/composer-send";
import { NewThread } from "./NewThread";

type Choice = { agentMode?: string | null; harnessId?: string };
let instances: AgentInstance[] = [];
let box: {
	top?: ReactNode;
	onSend: (s: SendEnvelope) => Promise<unknown>;
	onChoice: (c: Choice) => void;
	choice: { agentMode: string | null };
} | null = null;
const startThread = vi.fn(async (_: Record<string, unknown>) => ({
	investigationId: "t1",
}));

vi.mock("./Composer", () => ({
	Composer: (props: NonNullable<typeof box>) => {
		box = props;
		return <div data-testid="composer">{props.top}</div>;
	},
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({
		harnesses: [],
		instances,
		effective: undefined,
		model: "",
		models: {},
		efforts: {},
		axes: { accessLevels: {} },
		isLoading: false,
	}),
	defaultAccessOf: () => ({ level: { level: "supervised" } }),
}));
vi.mock("@/lib/api/hooks", () => ({
	useCreateIncident: () => ({ mutateAsync: vi.fn() }),
	useInvestigateIncident: () => ({ mutateAsync: vi.fn() }),
	useUpdateIncident: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: startThread }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	box = null;
	instances = [];
	startThread.mockClear();
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const draw = (agent?: string) =>
	act(async () =>
		root.render(
			<NewThread subject={{ kind: "none" }} branch={null} agent={agent} />,
		),
	);
const send = () =>
	act(async () => {
		await box?.onSend({
			text: "hello",
			attachments: [],
			quotes: [],
			references: [],
		});
	});

describe("NewThread switched to another agent in place (#1239)", () => {
	it("sends the picked mode on the agent it was picked for", async () => {
		await draw();
		await act(async () => box?.onChoice({ agentMode: "plan" }));
		await send();
		expect(startThread.mock.calls.map(([a]) => a.agentMode)).toEqual(["plan"]);
	});

	it("clears the mode picked for the previous agent: the next send names the new agent and no mode", async () => {
		await draw();
		await act(async () => box?.onChoice({ agentMode: "plan" }));
		const before = box?.choice.agentMode;
		await draw("codex");
		const after = box?.choice.agentMode;
		await send();
		const call = startThread.mock.calls[0]?.[0] ?? {};
		expect([before, after, "agentMode" in call, call.harness]).toEqual([
			"plan",
			null,
			false,
			"codex",
		]);
	});
});

const query = (id: string) =>
	document.querySelector<HTMLElement>('[data-testid="' + id + '"]');
const get = (id: string) => {
	const el = query(id);
	if (!el) throw new Error("Missing test element: " + id);
	return el;
};

it("only offers the chosen agent's instances, sends the picked instance and clears it when the agent switches", async () => {
	instances = [
		{
			id: "claude-work",
			harness: "claude-code",
			label: "Work",
			home: "/instances/claude-work/home",
			createdAt: "2026-01-01T00:00:00Z",
			endpoint: null,
			checked: null,
		},
	];
	pickerList.prime(await import("@/components/kit/PickerList"));
	await draw("codex");
	expect(query("composer-instance")).toBeNull();

	await draw("claude-code");
	expect(get("composer-instance").textContent).toBe("Your own login");
	await act(async () => get("composer-instance").click());
	expect(get("composer-instance-own").textContent).toBe("Your own login");
	await act(async () => get("composer-instance-claude-work").click());
	expect(get("composer-instance").textContent).toBe("Work");
	await send();

	await act(async () => box?.onChoice({ harnessId: "codex" }));
	expect(query("composer-instance")).toBeNull();
	await send();

	await act(async () => box?.onChoice({ harnessId: "claude-code" }));
	expect(get("composer-instance").textContent).toBe("Your own login");
	await send();
	expect(
		startThread.mock.calls.map(([input]) => [
			input.harness,
			input.agentInstance,
		]),
	).toEqual([
		["claude-code", "claude-work"],
		["codex", undefined],
		["claude-code", undefined],
	]);
});
