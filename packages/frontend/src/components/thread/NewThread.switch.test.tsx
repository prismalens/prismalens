// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance } from "@prismalens/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickerList } from "@/components/kit/Picker";
import type { ComposerProps, SlashCommand } from "./Composer";
import { seedNewThread } from "./composer/quote";
import { NewThread } from "./NewThread";

let instances: AgentInstance[] = [];
let harnesses: object[] = [];
let box: Pick<
	ComposerProps,
	"top" | "onSend" | "onChoice" | "choice" | "slash"
> | null = null;
const forkThread = vi.fn(async (_: Record<string, unknown>) => ({
	investigationId: "t2",
}));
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
		harnesses,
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
vi.mock("@/lib/api/hooks", () => ({}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: startThread }),
	useForkThread: () => ({ mutateAsync: forkThread }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("./CarryLine", () => ({
	CarryLine: ({ threadId }: { threadId: string }) => (
		<span data-testid="carry-line">{threadId}</span>
	),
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
	harnesses = [];
	startThread.mockClear();
	forkThread.mockClear();
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const draw = (
	agent?: string,
	props: Pick<Parameters<typeof NewThread>[0], "draft" | "onRepeat"> = {},
) =>
	act(async () =>
		root.render(
			<NewThread
				subject={{ kind: "none" }}
				branch={null}
				agent={agent}
				{...props}
			/>,
		),
	);
const send = () =>
	act(async () => {
		await box?.onSend(
			{
				text: "hello",
				attachments: [],
				quotes: [],
				references: [],
			},
			false,
		);
	});

describe("NewThread switched to another agent in place (#1239)", () => {
	it("sends the picked effort and speed on the agent they were picked for", async () => {
		harnesses = [
			{
				id: "claude-code",
				label: "Claude Code",
				installed: true,
				checked: null,
				models: { source: "harness", asOf: "", entries: [] },
			},
		];
		await draw("claude-code");
		await act(async () => box?.onChoice({ effort: "high" }));
		await act(async () => box?.onChoice({ fast: true }));
		await send();
		const call = startThread.mock.calls[0]?.[0] ?? {};
		expect([call.harness, call.effort, call.fast]).toEqual([
			"claude-code",
			"high",
			true,
		]);
	});

	it.each(
		["antigravity", "opencode"].flatMap((agent) =>
			(["supervised", "auto-edits", "auto", "full-access"] as const).map(
				(level) => [agent, level] as const,
			),
		),
	)("starts a thread on %s at the picked level %s", async (agent, level) => {
		await draw(agent);
		const other = level === "auto" ? "supervised" : "auto";
		await act(async () => box?.onChoice({ accessLevel: other }));
		expect(box?.choice.accessLevel).toBe(other);
		await act(async () => box?.onChoice({ accessLevel: level }));
		expect(box?.choice.accessLevel).toBe(level);
		await send();
		const call = startThread.mock.calls[0]?.[0] ?? {};
		expect([call.harness, call.accessLevel]).toEqual([agent, level]);
	});

	it("drops the previous agent's effort and speed when the box switches agent", async () => {
		await draw("claude-code");
		await act(async () => box?.onChoice({ effort: "high" }));
		await act(async () => box?.onChoice({ fast: true }));
		await draw("codex");
		await send();
		const call = startThread.mock.calls[0]?.[0] ?? {};
		expect([call.harness, "effort" in call, "fast" in call]).toEqual([
			"codex",
			false,
			false,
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

const claudeWork: AgentInstance = {
	id: "claude-work",
	harness: "claude-code",
	label: "Work",
	home: "/instances/claude-work/home",
	createdAt: "2026-01-01T00:00:00Z",
	endpoint: null,
	checked: null,
	localDefault: { permission: null },
};
const codexPersonal: AgentInstance = {
	...claudeWork,
	id: "codex-personal",
	harness: "codex",
	label: "Personal",
	home: "/instances/codex-personal/home",
};
const click = (id: string) => act(async () => get(id).click());
const pickWork = async () => {
	await click("composer-instance");
	await click("composer-instance-claude-work");
};
const options = () =>
	Array.from(
		document.querySelectorAll('[data-testid^="composer-instance-"]'),
		(el) => el.getAttribute("data-testid"),
	);

describe("NewThread instance choice (#1398)", () => {
	beforeEach(async () => {
		instances = [claudeWork, codexPersonal];
		pickerList.prime(await import("@/components/kit/PickerList"));
	});

	it("only offers the chosen agent's instances, sends the picked instance and clears it when the agent switches", async () => {
		await draw("claude-code");
		expect(get("composer-instance").textContent).toBe("Your own login");
		await click("composer-instance");
		expect(options()).toEqual([
			"composer-instance-own",
			"composer-instance-claude-work",
		]);
		await click("composer-instance-claude-work");
		expect(get("composer-instance").textContent).toBe("Work");
		await send();

		await act(async () => box?.onChoice({ harnessId: "codex" }));
		expect(get("composer-instance").textContent).toBe("Your own login");
		await click("composer-instance");
		expect(options()).toEqual([
			"composer-instance-own",
			"composer-instance-codex-personal",
		]);
		await act(async () =>
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			),
		);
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

	it("hides the instance picker when only other agents have instances", async () => {
		await draw("opencode");
		expect(query("composer-instance")).toBeNull();
	});

	it("sends Work with the new Claude model after a same-agent model pick", async () => {
		await draw("claude-code");
		await pickWork();
		await act(async () =>
			box?.onChoice({ harnessId: "claude-code", model: "sonnet" }),
		);
		await send();
		expect(
			startThread.mock.calls.map(([input]) => [
				input.harness,
				input.model,
				input.agentInstance,
			]),
		).toEqual([["claude-code", "sonnet", "claude-work"]]);
	});

	const repeat = () => {
		const command: SlashCommand | undefined = box?.slash?.find(
			(action) => action.id === "repeat",
		);
		if (!command) throw new Error("Repeat slash action is missing");
		return act(async () => command.run("Run the checks"));
	};

	it("prefills Repeat with its brief, agent and the selected Work instance", async () => {
		const onRepeat = vi.fn();
		await draw("claude-code", { onRepeat });
		await pickWork();
		await repeat();
		expect(onRepeat.mock.calls).toStrictEqual([
			[
				{
					brief: "Run the checks",
					subject: { kind: "none" },
					harness: "claude-code",
					model: "",
					effort: null,
					accessLevel: "supervised",
					agentInstance: "claude-work",
				},
			],
		]);
	});

	it("prefills Repeat without an agentInstance key when no instance is picked", async () => {
		const onRepeat = vi.fn();
		await draw("claude-code", { onRepeat });
		await repeat();
		expect(onRepeat.mock.calls).toStrictEqual([
			[
				{
					brief: "Run the checks",
					subject: { kind: "none" },
					harness: "claude-code",
					model: "",
					effort: null,
					accessLevel: "supervised",
				},
			],
		]);
	});

	it.each([true, false])(
		"sends a fork's picks, Fast %s among them, and nothing it did not pick",
		async (fast) => {
			seedNewThread("fork-draft", {
				quotes: [],
				references: [],
				forkOf: { id: "t0" },
			});
			await draw("claude-code", { draft: "fork-draft" });
			await send();
			await act(async () =>
				box?.onChoice({ model: "nova", effort: "high", accessLevel: "auto" }),
			);
			await act(async () => box?.onChoice({ fast }));
			await send();
			expect(forkThread.mock.calls.map(([a]) => a)).toStrictEqual([
				{ id: "t0", mode: "fork", harness: "claude-code", text: "hello" },
				{
					id: "t0",
					mode: "fork",
					harness: "claude-code",
					model: "nova",
					effort: "high",
					fast,
					accessLevel: "auto",
					text: "hello",
				},
			]);
		},
	);

	it("hides the instance picker for a fork even when Claude has an instance", async () => {
		seedNewThread("fork-draft", {
			quotes: [],
			references: [],
			forkOf: { id: "t0" },
		});
		await draw("claude-code", { draft: "fork-draft" });
		expect([
			query("carry-line")?.textContent,
			query("composer-instance"),
		]).toEqual(["t0", null]);
	});
});
