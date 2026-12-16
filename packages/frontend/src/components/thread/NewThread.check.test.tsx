// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentInstance, HarnessStatus } from "@prismalens/contracts";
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
import { loadEditorKit } from "./composer/editor/load-kit";
import {
	getEditor,
	pressKey,
	settleEditor,
	typeIn,
} from "./composer/editor/test-helpers";
import { NewThread } from "./NewThread";

let effective: HarnessStatus | undefined;
let instances: AgentInstance[] = [];
const startThread = vi.fn(
	async (_input: {
		signal?: AbortSignal;
		text?: string;
		attemptId?: string;
	}) => ({
		investigationId: "t1",
	}),
);
const navigate = vi.fn();

vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: (p: { onPick: (h: { id: string }, m: string) => void }) => (
		<button
			type="button"
			data-testid="model-chip"
			onClick={() => p.onPick({ id: "codex" }, "gpt-picked")}
		/>
	),
	EffortChip: (p: { onEffort: (e: string) => void }) => (
		<button
			type="button"
			data-testid="effort-chip"
			onClick={() => p.onEffort("high")}
		/>
	),
	ModeChip: (p: {
		onPick: (n: { accessLevel: string; agentMode: null }) => void;
	}) => (
		<button
			type="button"
			data-testid="access-chip"
			onClick={() => p.onPick({ accessLevel: "full-access", agentMode: null })}
		/>
	),
	effortLevels: () => ["high"],
	useAgentChoice: () => ({
		harnesses: effective ? [effective] : [],
		instances,
		effective,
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
/** Uploads run the real client; only the network is stubbed. */
const fetchStub = vi.fn<typeof fetch>();
const uploadedReply = () =>
	new Response(
		JSON.stringify({
			id: "11111111-1111-4111-8111-111111111111",
			name: "notes.txt",
			type: "text/plain",
			size: 5,
			kind: "file",
			incidentId: null,
			sha256: "x",
			createdAt: "2026-01-01T00:00:00.000Z",
		}),
		{ status: 200, headers: { "content-type": "application/json" } },
	);
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const checked = {
	at: "",
	outcome: "answers-acp",
	detail: "",
	version: null,
	companionVersion: null,
	servedModel: null,
	effort: null,
	modes: null,
	efforts: null,
	images: false,
	sandbox: null,
} as const;
/** Answers, its provider sign-in not checked: the gate warns and still sends. */
const unconfirmed = {
	id: "codex",
	label: "Codex",
	binary: "codex",
	installed: true,
	runnable: true,
	tested: null,
	install: "npm i -g @openai/codex",
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	loginHint: "Run `codex login` in a terminal",
	envModel: null,
	windowsOnlyPath: null,
	cliBinary: "",
	configDir: null,
	providerKeys: [],
	envVars: [],
	signIn: null,
	providerSignIn: "unchecked",
	models: { source: "harness", asOf: "", entries: [] },
	checked,
} as HarnessStatus;
vi.mock("@/components/usage/UsageLimitsPanel", () => ({
	ComposerUsageRing: () => null,
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>();
	return {
		...actual,
		fetchServerDraft: async () => null,
		useServerDraft: () => ({ data: null, isPending: false }),
		useSaveDraft: () => ({
			mutateAsync: vi.fn(async () => ({ rev: 1, generation: 0 })),
		}),
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The editor's code loads after the box paints; these tests start with it loaded.
beforeAll(() => loadEditorKit());

let container: HTMLDivElement;
let root: Root;
let mounted = false;
const MSG =
	"Checking Codex before your first message. This can take up to a minute.";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	startThread.mockReset();
	navigate.mockReset();
	fetchStub.mockReset();
	fetchStub.mockImplementation(async () => uploadedReply());
	vi.stubGlobal("fetch", fetchStub);
	instances = [];
	effective = unconfirmed;
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	mounted = false;
});
afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	if (mounted) await act(async () => root.unmount());
	container.remove();
});

const mount = async () => {
	mounted = true;
	await act(async () =>
		root.render(<NewThread subject={{ kind: "none" }} branch={null} />),
	);
	await settleEditor();
};
const box = () =>
	container.querySelector<HTMLElement>(
		'[data-testid="composer-input"]',
	) as HTMLElement;
const text = () => getEditor(box()).getText();
const wait = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
const cancelBtn = () =>
	[...container.querySelectorAll("button")].find(
		(b) => b.textContent?.trim() === "Cancel",
	);
/** Clicks the present Cancel and requires the latest start's signal aborted before it settles. */
const cancel = async () => {
	const btn = cancelBtn();
	if (!btn) throw new Error("Cancel button is not rendered");
	const signal = startThread.mock.calls.at(-1)?.[0]?.signal;
	expect(signal).toBeInstanceOf(AbortSignal);
	expect(signal?.aborted).toBe(false);
	await act(async () => btn.click());
	expect(signal?.aborted).toBe(true);
};
/** A start that stays open until released; resolves or rejects on demand. */
const held = () => {
	let ok!: (v: { investigationId: string }) => void;
	let no!: (e: Error) => void;
	startThread.mockImplementation(
		() =>
			new Promise((res, rej) => {
				ok = res;
				no = rej;
			}),
	);
	return {
		ok: (v = { investigationId: "t1" }) => ok(v),
		no: (e: Error) => no(e),
	};
};
const chips = () =>
	[...container.querySelectorAll('[data-testid="composer-file"]')]
		.map((c) => c.textContent)
		.join("|");
const attach = async () => {
	const input = container.querySelector<HTMLInputElement>(
		'[data-testid="composer-file-input"]',
	) as HTMLInputElement;
	Object.defineProperty(input, "files", {
		value: [new File(["hello"], "notes.txt", { type: "text/plain" })],
		configurable: true,
	});
	await act(async () => {
		input.dispatchEvent(new Event("change", { bubbles: true }));
	});
	await wait(10);
};
const click = (testId: string) =>
	act(async () => {
		const el = container.querySelector<HTMLButtonElement>(
			`[data-testid="${testId}"]`,
		);
		if (!el) throw new Error(`${testId} is not rendered`);
		el.click();
	});
const send = async (msg: string) => {
	await typeIn(box(), msg);
	await pressKey(box(), "Enter");
};

describe("NewThread first-send agent check", () => {
	it("shows the check message and Cancel after a send waits 400ms on the start", async () => {
		held();
		await mount();
		await send("go");
		expect(container.textContent).not.toContain(MSG);
		await wait(399);
		expect(container.textContent).not.toContain(MSG);
		await wait(1);
		expect(container.textContent).toContain(MSG);
		expect(cancelBtn()?.disabled).toBe(false);
	});

	it("shows no feedback when the start answers before 400ms, and navigates", async () => {
		startThread.mockResolvedValue({ investigationId: "t1" });
		await mount();
		await send("go");
		await wait(399);
		expect(container.textContent).not.toContain("Checking");
		expect(cancelBtn()).toBeUndefined();
		expect(navigate).toHaveBeenCalledTimes(1);
	});

	it("Cancel aborts the signal, keeps the text and does not navigate", async () => {
		const h = held();
		await mount();
		await send("keep me");
		await wait(400);
		await cancel();
		h.no(Object.assign(new Error("aborted"), { name: "AbortError" }));
		await wait(10);
		expect(text()).toBe("keep me");
		expect(navigate).not.toHaveBeenCalled();
		expect(container.textContent).not.toContain(MSG);
		expect(cancelBtn()).toBeUndefined();
	});

	it("Cancel works at once while the start is pending, before any feedback shows", async () => {
		const h = held();
		await mount();
		await send("keep me");
		expect(container.textContent).not.toContain(MSG);
		expect(cancelBtn()?.disabled).toBe(false);
		await cancel();
		h.no(Object.assign(new Error("aborted"), { name: "AbortError" }));
		await wait(10);
		expect(text()).toBe("keep me");
		expect(navigate).not.toHaveBeenCalled();
		expect(cancelBtn()).toBeUndefined();
	});

	it("Cancel keeps attachments", async () => {
		const h = held();
		await mount();
		await attach();
		expect(chips()).toContain("notes.txt");
		await send("with file");
		await wait(400);
		await cancel();
		h.no(Object.assign(new Error("aborted"), { name: "AbortError" }));
		await wait(10);
		expect(chips()).toContain("notes.txt");
		expect(text()).toBe("[notes.txt] with file");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("keeps the picked model, effort and access after Cancel", async () => {
		const h = held();
		await mount();
		await click("model-chip");
		await click("effort-chip");
		await click("access-chip");
		await send("again");
		await wait(400);
		await cancel();
		h.no(Object.assign(new Error("aborted"), { name: "AbortError" }));
		await wait(10);
		startThread.mockResolvedValue({ investigationId: "t2" });
		await pressKey(box(), "Enter");
		await wait(10);
		const attemptId = startThread.mock.calls[0]?.[0].attemptId;
		expect(attemptId).toMatch(/^[a-f0-9-]{36}$/);
		const payload = {
			attemptId,
			signal: expect.any(AbortSignal),
			subject: { kind: "none" },
			text: "again",
			draftScope: "new:home",
			harness: "codex",
			model: "gpt-picked",
			effort: "high",
			accessLevel: "full-access",
		};
		// The draft saved between the two sends, so only the retry carries its revision.
		expect(startThread.mock.calls.map((c) => c[0])).toStrictEqual([
			payload,
			{ ...payload, draftRev: 1 },
		]);
		const [first, second] = startThread.mock.calls.map((c) => c[0].signal);
		expect(second).not.toBe(first);
		expect(second?.aborted).toBe(false);
	});

	it("Cancel during the attachment upload releases the box at once, and a retry starts", async () => {
		// The attach-time copy fails, so the file is still to upload at send.
		fetchStub.mockResolvedValueOnce(new Response("{}", { status: 503 }));
		await mount();
		await attach();
		let signal: AbortSignal | null | undefined;
		fetchStub.mockImplementationOnce((_url, init) => {
			signal = init?.signal;
			return new Promise((_res, rej) =>
				signal?.addEventListener("abort", () => rej(signal?.reason)),
			);
		});
		startThread.mockResolvedValue({ investigationId: "t1" });
		await send("with file");
		expect(fetchStub).toHaveBeenCalledTimes(2);
		const btn = cancelBtn();
		if (!btn) throw new Error("Cancel button is not rendered");
		await act(async () => btn.click());
		await wait(10);
		expect(cancelBtn()).toBeUndefined();
		expect(signal?.aborted).toBe(true);
		expect(text()).toBe("[notes.txt] with file");
		expect(chips()).toContain("notes.txt");
		expect(startThread).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();

		await pressKey(box(), "Enter");
		await wait(10);
		expect(fetchStub).toHaveBeenCalledTimes(3);
		expect(startThread).toHaveBeenCalledTimes(1);
		const url = String(fetchStub.mock.calls[2]?.[0]);
		const sent = startThread.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(url).toBe(`/api/threads/drafts/${sent.draftKey}/attachments`);
		expect(sent.attachments).toStrictEqual([
			"11111111-1111-4111-8111-111111111111",
		]);
		expect(sent.text).toBe("with file");
		expect(sent.attachmentsAt).toEqual([0]);
		expect(navigate).toHaveBeenCalledTimes(1);
	});

	it("unmounting before success neither navigates nor aborts", async () => {
		const h = held();
		await mount();
		await send("go");
		await wait(400);
		const signal = startThread.mock.calls[0]?.[0]?.signal;
		await act(async () => root.unmount());
		mounted = false;
		h.ok();
		await wait(10);
		expect(signal?.aborted).toBe(false);
		expect(navigate).not.toHaveBeenCalled();
	});

	it("a failed check keeps the draft and shows the reason", async () => {
		const h = held();
		await mount();
		await send("draft text");
		await wait(400);
		h.no(new Error("Codex is not signed in: run codex login"));
		await wait(10);
		expect(container.textContent).toContain(
			"Codex is not signed in: run codex login",
		);
		expect(text()).toBe("draft text");
		expect(navigate).not.toHaveBeenCalled();
		expect(container.textContent).not.toContain(MSG);
	});

	it("a not-ready refusal shows its reason beside an Agent settings link", async () => {
		const h = held();
		await mount();
		await send("draft text");
		await wait(400);
		h.no(
			Object.assign(new Error("refused"), {
				data: {
					failure: "not-ready",
					harness: "codex",
					reason: "Codex needs sign-in",
				},
			}),
		);
		await wait(10);
		expect(container.textContent).toContain("Codex needs sign-in");
		const links = [...container.querySelectorAll("a, button")]
			.map((e) => e.textContent?.trim() ?? "")
			.filter((t) => /agent settings/i.test(t));
		expect(links).toHaveLength(1);
		expect(text()).toBe("draft text");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("unmounting while waiting, then a rejection, then a remount still has the draft", async () => {
		const h = held();
		await mount();
		await send("survive me");
		await wait(400);
		await act(async () => root.unmount());
		mounted = false;
		h.no(new Error("Codex is not signed in: run codex login"));
		await wait(10);
		root = createRoot(container);
		await mount();
		expect(text()).toBe("survive me");
		expect(navigate).not.toHaveBeenCalled();
	});
});
