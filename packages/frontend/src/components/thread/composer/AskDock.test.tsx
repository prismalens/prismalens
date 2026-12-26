// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AskAction,
	CanonicalEvent,
	PendingAsk,
} from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AskDock, DecidedList, decidedForYou } from "./AskDock";
import { decisionCopy } from "./decided.actions";
import { DockLeadProvider } from "./dock-lead";

const mockAnswerMutate = vi.fn();
const mockSecretMutate = vi.fn();
let mockOnHost = false;

vi.mock("@tanstack/react-router", async (actual) => ({
	...(await actual<object>()),
	Link: ({
		to,
		params,
		search,
		hash,
		children,
		...rest
	}: {
		to: string;
		params?: { id: string };
		search: object;
		hash?: string;
		children: ReactNode;
	}) => (
		<a
			{...rest}
			href={`${to.replace("$id", params?.id ?? "")}?${new URLSearchParams(Object.entries(search))}${hash ? `#${hash}` : ""}`}
		>
			{children}
		</a>
	),
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: mockOnHost }),
}));

vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: mockAnswerMutate, isPending: false }),
	useAnswerSecret: () => ({ mutate: mockSecretMutate, isPending: false }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	mockOnHost = false;
	mockAnswerMutate.mockReset();
	mockSecretMutate.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const q = <T extends HTMLElement = HTMLElement>(id: string) =>
	container.querySelector(`[data-testid="${id}"]`) as T;

const THREAD = "00000000-0000-4000-8000-000000000001";

const baseAsk = (over: Partial<PendingAsk>): PendingAsk => ({
	askId: "ask-1",
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Question title",
	openedAt: "2026-11-11T10:00:00.000Z",
	...over,
});

const command = (askId: string, openedAt: string) =>
	baseAsk({
		askId,
		openedAt,
		kind: "permission",
		permission: {
			toolKind: "execute",
			command: "make release",
			options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
		},
	});

const MERGE: AskAction = {
	kind: "merge",
	host: "github",
	repository: "acme/shop",
	number: 7,
	url: "https://github.com/acme/shop/pull/7",
	title: "Round cart totals per line",
	base: "main",
	method: "squash",
};

const PUSH: AskAction = {
	kind: "push",
	host: "github",
	repository: "acme/shop",
};

describe("AskDock (#1024)", () => {
	it("marks what a command ask can reach beside the command: run, tinted warn", async () => {
		const ask = baseAsk({
			askId: "ask-reach",
			kind: "permission",
			permission: {
				toolKind: "execute",
				command: "rm -rf build",
				options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
			},
		});
		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});
		const mark = q("ask-dock-reach");
		expect(mark.getAttribute("data-state")).toBe("run");
		expect(mark.getAttribute("aria-label")).toBe("Reach: Runs a command");
		expect(mark.querySelector("svg")?.getAttribute("class")).toContain(
			"text-warn",
		);
	});

	it("shows no reach mark on a question", async () => {
		const ask = baseAsk({
			questions: [
				{
					id: "q1",
					prompt: "Which?",
					multiSelect: false,
					allowOther: false,
					options: [{ id: "a", label: "A" }],
				},
			],
		});
		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});
		expect(q("ask-dock-reach")).toBeNull();
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("question single-choice click answers with the chosen option", async () => {
		const ask = baseAsk({
			askId: "ask-env",
			questions: [
				{
					id: "env",
					prompt: "Which environment?",
					multiSelect: false,
					allowOther: false,
					options: [
						{ id: "prod", label: "Production" },
						{ id: "staging", label: "Staging" },
					],
				},
			],
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const opt = q("ask-dock-option");
		expect(opt.textContent).toContain("Production");
		await act(async () => {
			opt.click();
		});

		expect(mockAnswerMutate).toHaveBeenCalledWith({
			id: THREAD,
			askId: "ask-env",
			answer: {
				kind: "question",
				answers: {
					env: { options: ["prod"] },
				},
			},
		});
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("key 2 picks the second option", async () => {
		const ask = baseAsk({
			askId: "ask-key",
			questions: [
				{
					id: "env",
					prompt: "Which environment?",
					multiSelect: false,
					allowOther: false,
					options: [
						{ id: "prod", label: "Production" },
						{ id: "staging", label: "Staging" },
					],
				},
			],
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		await act(async () => {
			document.body.dispatchEvent(
				new KeyboardEvent("keydown", { key: "2", bubbles: true }),
			);
		});

		expect(mockAnswerMutate).toHaveBeenCalledWith({
			id: THREAD,
			askId: "ask-key",
			answer: {
				kind: "question",
				answers: {
					env: { options: ["staging"] },
				},
			},
		});
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("approval Approve sends approve decision with scope once", async () => {
		const ask = baseAsk({
			askId: "ask-approval",
			kind: "permission",
			permission: {
				toolKind: "execute",
				options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
			},
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const allowBtn = q("ask-dock-allow");
		expect(allowBtn.textContent).toBe("Approve Alt Y");
		await act(async () => {
			allowBtn.click();
		});

		expect(mockAnswerMutate).toHaveBeenCalledWith({
			id: THREAD,
			askId: "ask-approval",
			answer: {
				kind: "permission",
				decision: "approve",
				scope: "once",
			},
		});
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("plan Keep planning sends deny decision", async () => {
		const ask = baseAsk({
			askId: "ask-plan",
			kind: "permission",
			title: "Plan ready",
			permission: {
				toolKind: "switch_mode",
				variant: "plan",
				options: [{ optionId: "a", name: "Approve", kind: "allow_once" }],
			},
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const denyBtn = q("ask-dock-deny");
		expect(denyBtn.textContent).toBe("Keep planning Alt N");
		await act(async () => {
			denyBtn.click();
		});

		expect(mockAnswerMutate).toHaveBeenCalledWith({
			id: THREAD,
			askId: "ask-plan",
			answer: {
				kind: "permission",
				decision: "deny",
			},
		});
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("input form answers with input kind and values", async () => {
		const ask = baseAsk({
			askId: "ask-input",
			kind: "input",
			input: {
				schema: {
					type: "object",
					properties: {
						channel: { type: "string", title: "Channel" },
					},
				},
			},
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const form = q<HTMLFormElement>("ask-dock-form");
		const input = form.querySelector("input") as HTMLInputElement;
		await act(async () => {
			const set = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			set?.call(input, "#ops");
			input.dispatchEvent(new Event("input", { bubbles: true }));
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});

		await act(async () => {
			form.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		expect(mockAnswerMutate).toHaveBeenCalledWith({
			id: THREAD,
			askId: "ask-input",
			answer: {
				kind: "input",
				values: { channel: "#ops" },
			},
		});
	});

	const onlyAlways = (source: PendingAsk["source"]) =>
		baseAsk({
			askId: "ask-always",
			kind: "permission",
			source,
			permission: {
				toolKind: "edit",
				options: [
					{ optionId: "w", name: "Always", kind: "allow_always" },
					{ optionId: "d", name: "Deny", kind: "reject_once" },
				],
			},
		});
	const dock = async (...asks: PendingAsk[]) => {
		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={asks} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});
	};
	const press = async (code: "KeyY" | "KeyN") => {
		await act(async () => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", { code, altKey: true, bubbles: true }),
			);
		});
	};

	const boxed = async (empty: boolean, multiSelect = false) => {
		const ask = baseAsk({
			askId: "ask-env",
			questions: [
				{
					id: "env",
					prompt: "Which environment?",
					multiSelect,
					allowOther: true,
					options: [
						{ id: "dev", label: "Development" },
						{ id: "prod", label: "Production" },
					],
				},
			],
		});
		await act(async () =>
			root.render(
				<TooltipProvider>
					<DockLeadProvider lead="ask" empty={empty} setAskWaiting={() => {}}>
						<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
						<input data-testid="composer-editor" />
						<input data-testid="another-field" />
					</DockLeadProvider>
				</TooltipProvider>,
			),
		);
	};
	const digit = async (at: string, key: string, more: object = {}) => {
		const e = new KeyboardEvent("keydown", {
			key,
			bubbles: true,
			cancelable: true,
			...more,
		});
		await act(async () => q(at).dispatchEvent(e));
		return e.defaultPrevented;
	};

	it("a shown number key pressed in the empty message box sends that choice at once", async () => {
		await boxed(true);
		expect(await digit("composer-editor", "2")).toBe(true);
		expect(mockAnswerMutate.mock.calls).toEqual([
			[
				{
					id: THREAD,
					askId: "ask-env",
					answer: {
						kind: "question",
						answers: { env: { options: ["prod"] } },
					},
				},
			],
		]);
	});

	it.each([
		["in a box that holds words", false, "composer-editor", {}],
		["in another field", true, "another-field", {}],
		["with Ctrl held", true, "composer-editor", { ctrlKey: true }],
	])("leaves a digit alone %s", async (_case, empty, at, more) => {
		await boxed(empty);
		expect(await digit(at, "1", more)).toBe(false);
		expect(mockAnswerMutate).not.toHaveBeenCalled();
	});

	it("where several choices may be picked, the key ticks one and Send beside them sends it", async () => {
		await boxed(true, true);
		await digit("composer-editor", "1");
		expect(mockAnswerMutate).not.toHaveBeenCalled();
		await act(async () => q("ask-dock-submit").click());
		expect(mockAnswerMutate.mock.calls[0]?.[0].answer).toEqual({
			kind: "question",
			answers: { env: { options: ["dev"] } },
		});
	});

	it("a permission offers no Skip and no field for a reason", async () => {
		await dock(command("ask-1", "2026-11-11T10:00:00.000Z"));
		expect(
			[...q("ask-dock").querySelectorAll("button")].map((b) => b.textContent),
		).toEqual(["", "Decline Alt N", "Approve Alt Y"]);
		expect(q("ask-dock").querySelectorAll("input,textarea")).toHaveLength(0);
	});

	const oneQuestion = (over: Record<string, unknown> = {}) =>
		baseAsk({
			title: "Which environment is slow?",
			questions: [
				{
					id: "env",
					prompt: "Which environment is slow?",
					multiSelect: false,
					allowOther: true,
					options: [
						{ id: "prod", label: "Production", description: "eu-west-1" },
						{ id: "staging", label: "Staging" },
					],
					...over,
				},
			],
		});

	it("heads the card with the whole question, once", async () => {
		await dock(oneQuestion());
		expect(q("ask-dock-title").textContent).toBe("Which environment is slow?");
		expect(
			q("ask-dock").textContent?.split("Which environment is slow?"),
		).toHaveLength(2);
	});

	it("heads each of several questions with its own words, the first in the card's heading alone", async () => {
		const [first] = oneQuestion().questions ?? [];
		if (!first) throw new Error("no question");
		await dock({
			...oneQuestion(),
			questions: [first, { ...first, id: "since", prompt: "Since when?" }],
		});
		expect(q("ask-dock-title").textContent).toBe("Which environment is slow?");
		expect(
			[...q("ask-dock").querySelectorAll("legend")].map((l) => l.textContent),
		).toEqual(["Since when?"]);
		expect(
			[
				...q("ask-dock").querySelectorAll('[data-testid="ask-dock-question"]'),
			].map((f) => f.getAttribute("aria-label")),
		).toEqual(["Which environment is slow?", "Since when?"]);
	});

	it("Skip answers a question the agent can do without as declined", async () => {
		await dock(oneQuestion());
		expect(q("ask-dock-decline").textContent).toBe("Skip");
		await act(async () => q("ask-dock-decline").click());
		expect(mockAnswerMutate.mock.calls.map(([sent]) => sent.answer)).toEqual([
			{ kind: "decline" },
		]);
	});

	it("a question the agent needs answered offers no Skip, while PrismaLens's own tool takes one", async () => {
		await dock(oneQuestion({ required: true }));
		expect(q("ask-dock-decline")).toBeNull();
		await dock({
			...oneQuestion({ required: true }),
			askId: "ask-tool",
			source: { kind: "tool", tool: "pl_ask_user", requestId: "r-1" },
		});
		expect(q("ask-dock-decline").textContent).toBe("Skip");
	});

	it.each([
		["needs a field", ["hours"], "Decline"],
		["needs none", [], "Skip"],
	])(
		"a form that %s closes with its own word",
		async (_case, required, word) => {
			await dock(
				baseAsk({
					kind: "input",
					input: {
						schema: {
							type: "object",
							properties: { hours: { type: "integer", title: "Hours" } },
							required,
						},
					},
				}),
			);
			expect(q("ask-dock-decline").textContent).toBe(word);
			await act(async () => q("ask-dock-decline").click());
			expect(mockAnswerMutate.mock.calls.map(([sent]) => sent.answer)).toEqual([
				{ kind: "decline" },
			]);
		},
	);

	it("tells its page which ask is on screen, and none while folded", async () => {
		const shown: (string | null)[] = [];
		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock
						asks={[oneQuestion()]}
						threadId={THREAD}
						agent="Agent"
						onShown={(id) => shown.push(id)}
					/>
				</TooltipProvider>,
			);
		});
		await act(async () => q("ask-dock-reply").click());
		expect(shown).toEqual(["ask-1", null]);
	});

	it.each([
		["optional", false, false],
		["required", true, true],
	])(
		"a question with many answers that is %s and has none picked: Send off is %s",
		async (_name, required, off) => {
			await dock(
				baseAsk({
					askId: `ask-many-${required}`,
					kind: "question",
					questions: [
						{
							id: "q1",
							prompt: "Which checks?",
							options: [
								{ id: "a", label: "Unit" },
								{ id: "b", label: "Lint" },
							],
							multiSelect: true,
							allowOther: false,
							required,
						},
					],
				}),
			);
			expect(q("ask-dock-submit").hasAttribute("disabled")).toBe(off);
			await act(async () => q("ask-dock-submit").click());
			expect(mockAnswerMutate.mock.calls.map(([sent]) => sent.answer)).toEqual(
				off ? [] : [{ kind: "question", answers: { q1: { options: [] } } }],
			);
		},
	);

	it("keeps a long command's two ends in view, says what it is, and opens it whole beside the thread", async () => {
		const long = Array.from({ length: 30 }, (_, i) => `echo step ${i}`).join(
			"\n",
		);
		const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
		await dock({
			...ask,
			title: long,
			permission: { ...ask.permission, command: long } as never,
		});
		expect(q("ask-summary").textContent).toBe("Runs a 30-line shell script");
		expect(q("ask-dock-subject").textContent).toBe(
			"echo step 0\necho step 1\necho step 2Read all 30 linesecho step 28\necho step 29",
		);
		expect(q("ask-read-all").getAttribute("href")).toBe(
			`/threads/${THREAD}?panel=command&command=ask-1`,
		);
	});

	it("folds a long title, whole behind Show all, with the buttons outside it", async () => {
		const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
		await dock({ ...ask, title: "Run the release ".repeat(60).trim() });
		const fold = q("ask-fold");
		expect(fold.contains(q("ask-dock-title"))).toBe(true);
		expect(fold.contains(q("ask-dock-allow"))).toBe(false);
		const toggle = fold.querySelector<HTMLElement>("button");
		expect(toggle?.textContent).toBe("Show all");
		await act(async () => toggle?.click());
		expect(fold.getAttribute("data-open")).toBe("true");
		expect(toggle?.textContent).toBe("Hide");
	});

	it("shows the agent's own words, the folder and the branch the command runs in", async () => {
		const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
		await dock({
			...ask,
			permission: {
				...ask.permission,
				cwd: "/home/ada/shop",
				branch: "fix/cart",
				says: "Cut the release",
			} as never,
		});
		expect(q("ask-says").textContent).toBe("Cut the release");
		expect(q("ask-place").textContent).toBe("In foldershopOn branchfix/cart");
	});

	it.each([
		["", "acme/shop", "In foldershop · own worktree"],
		[
			"/packages/api",
			"acme/shop",
			"In folderpackages/api in shop · own worktree",
		],
		["", null, "In folderown worktree"],
	])(
		"names the thread's own worktree by its project, and a press shows its whole path: %j in %s",
		async (under, project, place) => {
			const cwd = `/home/ada/worktrees/pl-ff1df825-ec2b-4ffc-86c8-9cb995dd93a1${under}`;
			const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
			await act(async () => {
				root.render(
					<TooltipProvider>
						<AskDock
							asks={[
								{ ...ask, permission: { ...ask.permission, cwd } as never },
							]}
							threadId={THREAD}
							agent="Claude Code"
							project={project}
						/>
					</TooltipProvider>,
				);
			});
			expect(q("ask-place").textContent).toBe(place);
			await act(async () => q("ask-folder").click());
			expect(q("ask-place").textContent).toBe(`In folder${cwd}`);
		},
	);

	it("names the thread's own pull request on a command it can't read", async () => {
		const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
		await dock({
			...ask,
			permission: {
				...ask.permission,
				pr: {
					number: 7,
					host: "github",
					url: "https://github.com/acme/shop/pull/7",
					title: "Round cart totals",
				},
			} as never,
		});
		expect(q("ask-pr").textContent).toBe("#7 Round cart totals");
		expect(q("ask-pr").getAttribute("href")).toBe(
			"https://github.com/acme/shop/pull/7",
		);
		expect(q("ask-action")).toBeNull();
	});

	it.each([
		["make release", undefined],
		["set -e\ncd shop\nmake release", "Read all 3 lines"],
		[`git push origin ${"x".repeat(50)}`, `git push origin ${"x".repeat(50)}`],
	])(
		"keeps one line for a command too long for 200%% zoom, which says how much it holds: %j",
		async (text, line) => {
			const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
			await dock({
				...ask,
				permission: { ...ask.permission, command: text } as never,
			});
			expect(q("ask-read-line")?.textContent).toBe(line);
		},
	);

	it("draws an agent's own push by what it does, with the exact command in view", async () => {
		const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
		await dock({
			...ask,
			title: "git push origin HEAD:main",
			permission: {
				...ask.permission,
				command: "git push origin HEAD:main",
				branch: "fix/cart",
				cwd: "/home/ada/shop",
				action: { ...PUSH, head: "fix/cart", base: "main" },
			} as never,
		});
		expect(q("ask-dock-allow").textContent).toBe("Push Alt Y");
		expect(q("ask-action-base").textContent).toBe("main");
		expect(q("ask-dock-subject").textContent).toBe("git push origin HEAD:main");
		expect(q("ask-place").textContent).toBe("In foldershop");
	});

	it("draws a short command whole, with no fold", async () => {
		await dock(command("ask-1", "2026-11-11T10:00:00.000Z"));
		expect(q("ask-dock-subject").textContent).toBe("make release");
		expect(q("ask-fold")).toBeNull();
	});

	it("moves focus to the next card itself, never its button, as an answered one leaves", async () => {
		const first = command("ask-1", "2026-11-11T10:00:00.000Z");
		const second = command("ask-2", "2026-11-11T10:01:00.000Z");
		await dock(first, second);
		await act(async () => {
			q("ask-dock-allow").focus();
			q("ask-dock-allow").click();
		});
		await dock(second);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(q("ask-dock").dataset.askId).toBe("ask-2");
		expect(document.activeElement).toBe(q("ask-dock"));
	});

	it("folds to what waits: approvals, questions or requests", async () => {
		const a = command("ask-1", "2026-11-11T10:00:00.000Z");
		await dock(a);
		await act(async () => q("ask-dock-reply").click());
		expect(q("ask-dock-hidden").textContent).toBe("1 approval waitsShow");
		await dock(a, { ...a, askId: "ask-2" });
		expect(q("ask-dock-hidden").textContent).toBe("2 approvals waitShow");
		await dock(a, baseAsk({ askId: "ask-2" }));
		expect(q("ask-dock-hidden").textContent).toBe("2 requests waitShow");
		const question = (askId: string) =>
			baseAsk({
				askId,
				kind: "question",
				questions: [
					{
						id: "q1",
						prompt: "Which one?",
						options: [{ id: "a", label: "Unit" }],
						multiSelect: false,
						allowOther: false,
						required: true,
					},
				],
			});
		await dock(question("ask-3"));
		expect(q("ask-dock-hidden").textContent).toBe("1 question waitsShow");
		await dock(question("ask-3"), question("ask-4"));
		expect(q("ask-dock-hidden").textContent).toBe("2 questions waitShow");
	});

	it("shows a command once when the title only repeats it, beside the control that hides the card", async () => {
		const asking = (title: string) => ({
			...baseAsk({ askId: "ask-run", title }),
			permission: {
				toolKind: "execute" as const,
				options: [],
				command: "pnpm db:migrate --env staging",
			},
		});
		await dock(asking("`pnpm db:migrate --env staging`"));
		const card = q("ask-dock");
		expect(q("ask-dock-title")).toBeNull();
		expect(q("ask-dock-subject").textContent).toBe(
			"pnpm db:migrate --env staging",
		);
		expect(card.textContent?.split("pnpm db:migrate")).toHaveLength(2);
		expect(
			q("ask-dock-subject")
				.closest("header")
				?.querySelector('[data-testid="ask-dock-reply"]'),
		).not.toBeNull();
		await dock(asking("Update the staging database"));
		expect(q("ask-dock-title").textContent).toBe("Update the staging database");
		expect(q("ask-dock-subject").textContent).toBe(
			"pnpm db:migrate --env staging",
		);
	});

	it("draws an ask that names its action as that action's card, and its buttons answer it", async () => {
		await dock({
			...command("ask-merge", "2026-11-11T10:00:00.000Z"),
			source: { kind: "tool", tool: "pl_pr_merge", requestId: "ask-merge" },
			permission: {
				toolKind: "other",
				options: [],
				identity: "merge-7",
				action: MERGE,
			},
		});
		expect(q("ask-action-title").textContent).toBe(
			"Round cart totals per line",
		);
		expect(q("ask-dock-title")).toBeNull();
		expect(q("ask-dock-subject")).toBeNull();
		expect(q("ask-dock-why")).toBeNull();
		expect(
			[...container.querySelectorAll("[aria-keyshortcuts]")].map(
				(b) => b.textContent,
			),
		).toEqual(["Decline Alt N", "Squash and merge Alt Y"]);
		await act(async () => q("ask-dock-allow").click());
		await act(async () => q("ask-dock-deny").click());
		await press("KeyY");
		await press("KeyN");
		const answer = (decision: "approve" | "deny") => ({
			id: THREAD,
			askId: "ask-merge",
			answer:
				decision === "approve"
					? { kind: "permission", decision, scope: "once" }
					: { kind: "permission", decision },
		});
		expect(mockAnswerMutate.mock.calls.map((c) => c[0])).toEqual([
			answer("approve"),
			answer("deny"),
			answer("approve"),
			answer("deny"),
		]);
	});

	it("an agent ask with only a standing allow offers no Allow once, and Alt+Y sends nothing (#1180)", async () => {
		await dock(onlyAlways({ kind: "agent" }));
		expect(q("ask-dock-allow")).toBeNull();
		await press("KeyY");
		expect(mockAnswerMutate).not.toHaveBeenCalled();
		await press("KeyN");
		expect(mockAnswerMutate.mock.calls.map((c) => c[0])).toEqual([
			{
				id: THREAD,
				askId: "ask-always",
				answer: { kind: "permission", decision: "deny" },
			},
		]);
	});

	it("a PrismaLens tool ask keeps Approve whatever options it lists (#1180)", async () => {
		await dock(
			onlyAlways({ kind: "tool", tool: "pl_run", requestId: "ask-always" }),
		);
		expect(q("ask-dock-allow").textContent).toBe("Approve Alt Y");
		await press("KeyY");
		expect(mockAnswerMutate.mock.calls.map((c) => c[0])).toEqual([
			{
				id: THREAD,
				askId: "ask-always",
				answer: { kind: "permission", decision: "approve", scope: "once" },
			},
		]);
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("secret calls useAnswerSecret with value and never calls useAnswerAsk", async () => {
		const ask = baseAsk({
			askId: "ask-secret-id",
			kind: "secret",
			source: {
				kind: "tool",
				tool: "pl_secret_request",
				requestId: "ask-secret-id",
			},
			title: "GRAFANA_TOKEN",
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const secretInput = q<HTMLInputElement>("ask-dock-secret");
		await act(async () => {
			const set = Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set;
			set?.call(secretInput, "secret-token-val");
			secretInput.dispatchEvent(new Event("input", { bubbles: true }));
			secretInput.dispatchEvent(new Event("change", { bubbles: true }));
		});

		const form = secretInput.closest("form");
		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		expect(mockSecretMutate).toHaveBeenCalledWith(
			{
				id: THREAD,
				requestId: "ask-secret-id",
				value: "secret-token-val",
			},
			expect.anything(),
		);
		expect(mockAnswerMutate).not.toHaveBeenCalled();
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("requiresHost: true says who can approve and why, and keeps Allow and Deny in view but disabled", async () => {
		const ask = baseAsk({
			askId: "ask-host",
			kind: "permission",
			requiresHost: true,
			permission: {
				toolKind: "execute",
				options: [
					{ optionId: "a", name: "Allow", kind: "allow_once" },
					{ optionId: "d", name: "Deny", kind: "reject_once" },
				],
			},
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const hostNotice = q("ask-dock-host");
		expect(hostNotice.textContent).toBe(
			"Only the computer running PrismaLens can answer this: a PrismaLens tool asked, and its answers stay on that computer.",
		);
		expect(
			container.querySelector<HTMLButtonElement>(
				'[data-testid="ask-dock-allow"]',
			)?.disabled,
		).toBe(true);
		expect(
			container.querySelector<HTMLButtonElement>(
				'[data-testid="ask-dock-deny"]',
			)?.disabled,
		).toBe(true);
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("requiresHost: true on the host's own session shows the Approve and Decline buttons, no host notice", async () => {
		mockOnHost = true;
		const ask = baseAsk({
			askId: "ask-host-owner",
			kind: "permission",
			requiresHost: true,
			permission: {
				toolKind: "execute",
				options: [
					{ optionId: "a", name: "Allow", kind: "allow_once" },
					{ optionId: "d", name: "Deny", kind: "reject_once" },
				],
			},
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		expect(container.querySelector('[data-testid="ask-dock-host"]')).toBeNull();
		expect(q("ask-dock-allow").textContent).toBe("Approve Alt Y");
		expect(q("ask-dock-deny").textContent).toBe("Decline Alt N");
	});

	// 90f8ff442 tightens ask dock pager to compact "1/3" format and adds hint tooltips.
	it("three asks render 1/3 oldest first", async () => {
		const ask1 = baseAsk({
			askId: "ask-1",
			title: "First Oldest",
			openedAt: "2026-11-11T10:00:00.000Z",
		});
		const ask2 = baseAsk({
			askId: "ask-2",
			title: "Second",
			openedAt: "2026-11-11T10:05:00.000Z",
		});
		const ask3 = baseAsk({
			askId: "ask-3",
			title: "Third Latest",
			openedAt: "2026-11-11T10:10:00.000Z",
		});

		// Pass them scrambled
		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock
						asks={[ask3, ask1, ask2]}
						threadId={THREAD}
						agent="Claude Code"
					/>
				</TooltipProvider>,
			);
		});

		expect(q("ask-dock-page").textContent).toBe("1/3");
		expect(q("ask-dock-title").textContent).toBe("First Oldest");
	});

	// adaaf52a6 moves the ask reason into a hint, so AskDock renders inside TooltipProvider.
	it("Escape hides the card without calling any mutate", async () => {
		const ask = baseAsk({
			askId: "ask-esc",
		});

		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock asks={[ask]} threadId={THREAD} agent="Claude Code" />
				</TooltipProvider>,
			);
		});

		const section = q("ask-dock");
		await act(async () => {
			section.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});

		expect(q("ask-dock-hidden")).not.toBeNull();
		expect(mockAnswerMutate).not.toHaveBeenCalled();
		expect(mockSecretMutate).not.toHaveBeenCalled();
	});
});

describe("Decided for you (#1101)", () => {
	const answer = (
		askId: string,
		outcome: "allowed" | "mode_kept" | "unattended" | "approved",
		toolKind: string | null,
		title: string,
		ts: string,
	): CanonicalEvent => ({
		kind: "permission_answer",
		runId: THREAD,
		branchId: "main",
		path: [],
		seq: 1,
		ts,
		askId,
		outcome,
		title,
		toolKind,
	});
	const events: CanonicalEvent[] = [
		answer("a1", "allowed", "execute", "pnpm test", "2026-11-12T10:00:00.000Z"),
		answer(
			"a2",
			"allowed",
			"read",
			"Read src/pool.ts",
			"2026-11-12T10:01:00.000Z",
		),
		answer(
			"a3",
			"approved",
			"edit",
			"Edit src/pool.ts",
			"2026-11-12T10:02:00.000Z",
		),
		answer(
			"a4",
			"mode_kept",
			"switch_mode",
			"Switch to plan",
			"2026-11-12T10:03:00.000Z",
		),
		answer(
			"a5",
			"unattended",
			"execute",
			"rm -rf build",
			"2026-11-12T10:04:00.000Z",
		),
	];

	it("keeps the calls no person answered, newest first, and leaves out reads", () => {
		expect(decidedForYou(events)).toEqual([
			{
				key: "a5",
				at: "2026-11-12T10:04:00.000Z",
				title: "rm -rf build",
				toolKind: "execute",
				outcome: "blocked",
				why: "unattended",
			},
			{
				key: "a4",
				at: "2026-11-12T10:03:00.000Z",
				title: "Switch to plan",
				toolKind: "switch_mode",
				outcome: "blocked",
				why: "mode-kept",
			},
			{
				key: "a1",
				at: "2026-11-12T10:00:00.000Z",
				title: "pnpm test",
				toolKind: "execute",
				outcome: "approved",
				why: "mode",
			},
		]);
	});

	it("leaves out PrismaLens's housekeeping, and keeps what it did for the person", () => {
		const allowed = (id: string, title: string) =>
			answer(id, "allowed", "other", title, "2026-11-12T10:05:00.000Z");
		expect(
			decidedForYou([
				allowed("b1", "mcp__prismalens__pl_thread_title"),
				allowed("b2", "mcp__prismalens__pl_pr_create"),
			]).map((d) => d.title),
		).toEqual(["mcp__prismalens__pl_pr_create"]);
	});

	it("leaves out a PrismaLens call the person was then asked about, for they decided it", () => {
		const at = "2026-11-12T10:05:00.000Z";
		const call = answer(
			"b2",
			"allowed",
			"other",
			"mcp__prismalens__pl_pr_create",
			at,
		);
		const asked = (tool: string, openedAt: string) =>
			decidedForYou([
				call,
				{
					kind: "ask_opened",
					ask: baseAsk({
						openedAt,
						source: { kind: "tool", tool, requestId: "r1" },
					}),
				} as CanonicalEvent,
			]).length;
		expect([
			asked("pl_pr_create", "2026-11-12T10:05:00.200Z"),
			asked("pl_pr_finish", "2026-11-12T10:05:00.200Z"),
			asked("pl_pr_create", "2026-11-12T10:04:00.000Z"),
		]).toEqual([0, 1, 1]);
	});

	it("folds to approved and blocked counts, and opens to one row per call", async () => {
		await act(async () => {
			root.render(
				<TooltipProvider>
					<DecidedList decided={decidedForYou(events)} />
				</TooltipProvider>,
			);
		});
		expect(q("decided-approved").textContent).toBe("1 approved for you");
		expect(q("decided-blocked").textContent).toBe("2 blocked");
		expect(q("decided-list")).toBeNull();
		// No rule of the person's answered these, so there is none to go to.
		expect(q("decided-rules")).toBeNull();
		await act(async () => q("decided-toggle").click());
		const rows = Array.from(
			container.querySelectorAll('[data-testid="decided-row"]'),
		).map((r) => [
			r.getAttribute("data-outcome"),
			r.querySelector(".font-mono")?.textContent,
		]);
		expect(rows).toEqual([
			["blocked", "rm -rf build"],
			["blocked", "Switch to plan"],
			["approved", "pnpm test"],
		]);
		expect(
			container
				.querySelector('[data-testid="decided-row"] [data-mark="decided"]')
				?.getAttribute("aria-label"),
		).toBe("Decided for you: Blocked: nobody was watching this run");
	});

	it("links a call an Always allow answered to that rule in Settings", async () => {
		await act(async () => {
			root.render(
				<TooltipProvider>
					<DecidedList
						open
						decided={decidedForYou([
							{
								...events.find((e) => "askId" in e && e.askId === "a1"),
								allowanceId: "r7",
							} as CanonicalEvent,
						])}
					/>
				</TooltipProvider>,
			);
		});
		expect(q("decided-rules").textContent).toBe("Always allowed");
		expect(q("decided-rules").getAttribute("href")).toBe(
			"/settings?tab=permissions#allowance-r7",
		);
		expect(q("decided-rule").textContent).toBe("pnpm test");
		expect(q("decided-rule").getAttribute("href")).toBe(
			"/settings?tab=permissions#allowance-r7",
		);
	});

	it("draws nothing when no call was decided for you", async () => {
		await act(async () => {
			root.render(
				<TooltipProvider>
					<DecidedList decided={[]} />
				</TooltipProvider>,
			);
		});
		expect(q("decided")).toBeNull();
	});
});

describe("decision.copy (#1101)", () => {
	it("copies the decided call's title", async () => {
		const clip = await import("@/lib/clipboard");
		const spy = vi.spyOn(clip, "copyText").mockResolvedValue(true);
		decisionCopy.run({ title: "pnpm test --filter api", facts: {} });
		expect(spy).toHaveBeenCalledWith("pnpm test --filter api");
		spy.mockRestore();
	});
});

describe("Always allow in the dock card", () => {
	const once = [
		{ optionId: "a", name: "Allow", kind: "allow_once" },
		{ optionId: "r", name: "Reject", kind: "reject_once" },
	];
	const standing = { optionId: "s", name: "Always", kind: "allow_always" };

	it.each([
		["no allow_always", false, once, undefined],
		["an allow_always", true, [...once, standing], undefined],
		[
			"no allow_always but a rule PrismaLens holds",
			true,
			once,
			{ kind: "command", rule: "npm test", label: "npm test" },
		],
	])(
		"with %s among the options, shows the button: %s",
		async (_case, shown, options, allow) => {
			const ask = baseAsk({
				kind: "permission",
				permission: {
					toolKind: "execute",
					command: "npm test",
					options,
					allow,
				},
			} as Partial<PendingAsk>);
			await act(async () => {
				root.render(
					<TooltipProvider>
						<AskDock asks={[ask]} threadId={THREAD} agent="OpenCode" />
					</TooltipProvider>,
				);
			});
			expect(container.textContent).toContain("npm test");
			expect(q("ask-dock-always") !== null).toBe(shown);
			expect(container.textContent?.includes("Always allow")).toBe(shown);
		},
	);
});
