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
let box: Pick<
	ComposerProps,
	"top" | "onSend" | "onChoice" | "choice" | "slash"
> | null = null;
const startThread = vi.fn(async (_: Record<string, unknown>) => ({
	investigationId: "t1",
}));

const forkThread = vi.hoisted(() =>
	vi.fn(async (_: Record<string, unknown>) => ({ investigationId: "t2" })),
);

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

	it("Run anyway on a fork of t0 sends acceptRating and the displayed harness, with the instance picker hidden", async () => {
		seedNewThread("fork-rating", {
			quotes: [],
			references: [],
			forkOf: { id: "t0" },
		});
		await draw("claude-code", { draft: "fork-rating" });
		await act(async () => {
			await box?.onSend(
				{
					text: "hello",
					attachments: [],
					quotes: [],
					references: [],
					acceptRating: true,
				},
				false,
			);
		});
		expect([
			query("composer-instance"),
			startThread.mock.calls.length,
			forkThread.mock.calls.map(([input]) => [
				input.acceptRating,
				input.harness,
			]),
		]).toEqual([null, 0, [[true, "claude-code"]]]);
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
