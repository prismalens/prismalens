// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { pickerList } from "@/components/kit/Picker";
import { loadEditorKit } from "@/components/thread/composer/editor/load-kit";
import { settleEditor } from "@/components/thread/composer/editor/test-helpers";
import { HomeComposer } from "./HomeComposer";

const h = vi.hoisted(() => ({
	status: {} as {
		harnesses: unknown[];
		selection: { harness: string };
		instances?: unknown[];
	},
	setting: "auto",
}));

vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({
		mutateAsync: async () => ({ rev: 1, generation: 0 }),
	}),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useStartThread: () => ({ mutateAsync: vi.fn() }),
	useForkThread: () => ({ mutateAsync: vi.fn() }),
	useThreadSettings: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks", () => {
	const settings = { data: { harness: h.setting }, isLoading: false };
	const useAllRepositories = () => ({
		data: { data: [] },
		failure: null,
		settled: true,
	});
	return {
		useHarnesses: () => ({ data: h.status, isLoading: false, isError: false }),
		useHarnessSettings: () => settings,
		useUpdateHarnessSettings: () => ({ mutate: vi.fn() }),
		useCheckHarness: () => ({ mutate: vi.fn(), isPending: false }),
		useAllRepositories,
		useRepositories: useAllRepositories,
	};
});
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useRunBase: () => ({ data: undefined, refetch: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => ({ data: undefined }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));
vi.mock("@/components/shell/RestartNotice", () => ({
	RestartNotice: () => null,
}));
vi.mock("./HomeHandover", () => ({ HomeHandover: () => null }));

const agent = (
	id: string,
	label: string,
	models: [string, string][],
	over: Record<string, unknown> = {},
) => ({
	id,
	label,
	installed: true,
	runnable: true,
	modelVia: "acp",
	envModel: null,
	localDefault: { permission: null },
	checked: {
		outcome: "answers-acp",
		detail: "answers ACP",
		servedModel: models[0]?.[0],
		providers: null,
	},
	models: {
		source: "harness",
		state: "confirmed",
		asOf: "",
		entries: models.map(([m, name]) => ({ id: m, name, status: null })),
	},
	...over,
});
const FREE = "opencode/deepseek-free";
const opencode = agent("opencode", "OpenCode", [
	[FREE, "DeepSeek Free"],
	["opencode/pickle", "Big Pickle"],
]);
const claude = (over = {}) =>
	agent(
		"claude-code",
		"Claude Code",
		[
			["opus", "Opus"],
			["haiku", "Haiku"],
		],
		over,
	);
const outOfCredit = {
	accountStops: [{ provider: null, mode: "out_of_credit" }],
};

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeAll(async () => {
	await loadEditorKit();
	pickerList.prime(await import("@/components/kit/PickerList"));
});
beforeEach(() => {
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const draw = async (
	selected: string,
	harnesses: unknown[],
	instances: unknown[] = [],
) => {
	h.status = { harnesses, selection: { harness: selected }, instances };
	await act(async () => root.render(<HomeComposer onSearch={() => {}} />));
	await settleEditor();
};
const get = (id: string) => {
	const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	if (!el) throw new Error(`no ${id}`);
	return el;
};
const box = () => ({
	agent: get("composer-agent-ready").textContent,
	model: get("agent-picker").getAttribute("aria-label"),
});

describe("Home's box picks its agent", () => {
	it("opens the agents and their models from the agent chip, and a pick changes the box's agent and model", async () => {
		await draw("claude-code", [claude(), opencode]);
		expect(box()).toEqual({
			agent: "Claude Code",
			model: "Model: Opus · via Claude Code",
		});
		await act(async () => get("composer-agent-ready").click());
		await act(async () => get("rail-opencode").click());
		const row = [
			...document.querySelectorAll<HTMLElement>('[data-testid="model-option"]'),
		].find((o) => o.textContent?.includes("Big Pickle"));
		await act(async () => row?.click());
		expect(box()).toEqual({
			agent: "OpenCode",
			model: "Model: Big Pickle · via OpenCode",
		});
	});

	it("keeps the agent it first showed when a later check makes the server prefer another", async () => {
		await draw("opencode", [claude({ checked: null }), opencode]);
		expect(box().agent).toBe("OpenCode");
		await draw("claude-code", [claude(), opencode]);
		expect(box()).toEqual({
			agent: "OpenCode",
			model: "Model: DeepSeek Free · via OpenCode",
		});
	});

	it("moves to the server's next agent when the one it shows runs out of credit", async () => {
		await draw("claude-code", [claude(), opencode]);
		await draw("opencode", [claude(outOfCredit), opencode]);
		expect(box().agent).toBe("OpenCode");
	});

	it("says a stopped agent is out of credit, on the chip and under the box", async () => {
		await draw("claude-code", [claude(outOfCredit)]);
		const chip = get("composer-agent-ready");
		expect(chip.getAttribute("aria-label")).toBe(
			"Agent: Claude Code is out of credit on its API account",
		);
		expect(chip.getAttribute("data-mark-state")).toBe("signIn");
		expect(container.textContent).toContain(
			"Claude Code is out of credit on its API account. Check it in Settings, Agent.",
		);
	});

	const work = (over: Record<string, unknown> = {}) => {
		const { checked, models, localDefault } = claude();
		return {
			id: "claude-work",
			harness: "claude-code",
			label: "Work",
			checked,
			models,
			localDefault,
			envModel: null,
			readiness: { state: "ready", ready: true, shared: false, missing: null },
			...over,
		};
	};
	const pickWork = async () => {
		await act(async () => get("composer-instance").click());
		await act(async () => get("composer-instance-claude-work").click());
	};
	const stopped = "Claude Code is out of credit on its API account";
	const said = () => ({
		chip: get("composer-agent-ready").getAttribute("aria-label"),
		box: container.textContent?.includes(stopped),
	});

	it("reads ready on an added login while the person's own is out of credit", async () => {
		await draw("claude-code", [claude(outOfCredit)], [work()]);
		expect(said()).toEqual({ chip: `Agent: ${stopped}`, box: true });
		await pickWork();
		expect(said()).toEqual({ chip: "Agent: Claude Code ready", box: false });
	});

	it("says an added login is out of credit while the person's own is ready", async () => {
		const readiness = {
			state: "account-stopped",
			ready: false,
			shared: false,
			missing: null,
		};
		await draw(
			"claude-code",
			[claude()],
			[work({ ...outOfCredit, readiness })],
		);
		expect(said()).toEqual({ chip: "Agent: Claude Code ready", box: false });
		await pickWork();
		expect(said()).toEqual({ chip: `Agent: ${stopped}`, box: true });
	});
});
