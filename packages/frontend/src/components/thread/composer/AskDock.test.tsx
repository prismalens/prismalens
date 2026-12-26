// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, PendingAsk } from "@prismalens/contracts";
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

let made = 0;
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

describe("AskDock (#1024)", () => {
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
		expect(allowBtn.textContent).toBe("Approve");
		expect(allowBtn.getAttribute("aria-keyshortcuts")).toBe("Alt+Y");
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
		expect(denyBtn.textContent).toBe("Keep planning");
		expect(denyBtn.getAttribute("aria-keyshortcuts")).toBe("Alt+N");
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

	let boxedId = "";
	const boxed = async (empty: boolean, multiSelect = false) => {
		boxedId = `ask-box-${++made}`;
		const ask = baseAsk({
			askId: boxedId,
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
					askId: boxedId,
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
		).toEqual(["", "Decline", "Approve"]);
		expect(q("ask-dock").querySelectorAll("input,textarea")).toHaveLength(0);
	});

	const oneQuestion = (over: Record<string, unknown> = {}) =>
		baseAsk({
			askId: `one-${++made}`,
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

	it("heads a request its first question titles with the question on screen, repeating no prompt", async () => {
		const [first] = oneQuestion().questions ?? [];
		if (!first) throw new Error("no question");
		await dock({
			...oneQuestion(),
			questions: [first, { ...first, id: "since", prompt: "Since when?" }],
		});
		expect(q("ask-dock-title").textContent).toBe("Which environment is slow?");
		expect(q("ask-dock").querySelectorAll("legend")).toHaveLength(0);
		await act(async () => q("ask-dock-option").click());
		expect(q("ask-dock-title").textContent).toBe("Since when?");
		expect(q("ask-dock-question").getAttribute("aria-label")).toBe(
			"Since when?",
		);
		expect(q("ask-dock").querySelectorAll("legend")).toHaveLength(0);
	});

	it("keeps a title no question repeats, and heads each question with its own prompt", async () => {
		const [first] = oneQuestion().questions ?? [];
		if (!first) throw new Error("no question");
		await dock({
			...oneQuestion(),
			title: "About the slowness",
			questions: [first, { ...first, id: "since", prompt: "Since when?" }],
		});
		expect(q("ask-dock-title").textContent).toBe("About the slowness");
		expect(q("ask-dock-question").querySelector("legend")?.textContent).toBe(
			"Which environment is slow?",
		);
		await act(async () => q("ask-dock-option").click());
		expect(q("ask-dock-title").textContent).toBe("About the slowness");
		expect(q("ask-dock-question").querySelector("legend")?.textContent).toBe(
			"Since when?",
		);
	});

	it("Skip answers a question the agent can do without as declined", async () => {
		await dock(oneQuestion());
		expect(q("ask-dock-decline").textContent).toBe("Skip");
		expect(q("ask-dock-step")).toBeNull();
		expect(q("ask-dock-back")).toBeNull();
		expect(q("ask-dock-next")).toBeNull();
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
		const asked = oneQuestion();
		await act(async () => {
			root.render(
				<TooltipProvider>
					<AskDock
						asks={[asked]}
						threadId={THREAD}
						agent="Agent"
						onShown={(id) => shown.push(id)}
					/>
				</TooltipProvider>,
			);
		});
		await act(async () => q("ask-dock-reply").click());
		expect(shown).toEqual([asked.askId, null]);
	});

	it.each([
		["optional", false],
		["required", true],
	])(
		"a question with many answers that is %s and has none picked keeps Send off and sends nothing",
		async (_name, required) => {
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
			expect(q("ask-dock-submit").hasAttribute("disabled")).toBe(true);
			await act(async () => q("ask-dock-submit").click());
			expect(mockAnswerMutate).not.toHaveBeenCalled();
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
		expect(q("ask-dock-title")).toBeNull();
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

	it.each([
		["make release", undefined],
		["set -e\ncd shop\nmake release", "3 lines"],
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

	it.each([
		["git push --force origin main", "Publish the fix"],
		["gh pr merge 7 --squash --delete-branch", "Merge the reviewed work"],
	])(
		"heads any command with the agent's own reason, then the command as it runs, and says Approve: %s",
		async (text, says) => {
			const ask = command("ask-1", "2026-11-11T10:00:00.000Z");
			await dock({
				...ask,
				title: text,
				permission: { ...ask.permission, command: text, says } as never,
			});
			const [reason, line] = [q("ask-dock-title"), q("ask-dock-subject")];
			expect(reason.textContent).toBe(says);
			expect(line.textContent).toBe(text);
			expect(reason.compareDocumentPosition(line)).toBe(
				Node.DOCUMENT_POSITION_FOLLOWING,
			);
			expect(
				[...container.querySelectorAll("[aria-keyshortcuts]")].map(
					(b) => b.textContent,
				),
			).toEqual(["Decline", "Approve"]);
			expect(q("ask-dock").textContent).toBe(`${says}${text}DeclineApprove`);
		},
	);

	it.each(["make release", "Bash"])(
		"lets a command stand alone when the agent gave no reason, under the title %s",
		async (title) => {
			await dock({ ...command("ask-1", "2026-11-11T10:00:00.000Z"), title });
			expect(q("ask-dock").textContent).toBe("make releaseDeclineApprove");
		},
	);

	it("shows a PrismaLens tool's call by its title and what it was sent", async () => {
		const input = '{"action":"merge","method":"squash"}';
		await dock({
			...command("ask-merge", "2026-11-11T10:00:00.000Z"),
			title: "Merge PR #7",
			source: { kind: "tool", tool: "pl_pr_finish", requestId: "ask-merge" },
			permission: { toolKind: "act", options: [], input },
		});
		expect(q("ask-dock-title").textContent).toBe("Merge PR #7");
		expect(q("ask-dock-subject").textContent).toBe(input);
		expect(q("ask-dock-allow").textContent).toBe("Approve");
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
		expect(q("ask-dock-allow").textContent).toBe("Approve");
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
		expect(q("ask-dock-allow").textContent).toBe("Approve");
		expect(q("ask-dock-deny").textContent).toBe("Decline");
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

describe("the answer buttons at the box", () => {
	const held = (source: PendingAsk["source"] = { kind: "agent" }) =>
		baseAsk({
			askId: "ask-held",
			kind: "permission",
			title: "npm test",
			source,
			permission: {
				toolKind: "execute",
				command: "npm test",
				options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
				allow: { kind: "exact", rule: "npm test", label: "npm test" },
			},
		});
	const dock = (ask: PendingAsk, project: string | null = null) =>
		act(async () =>
			root.render(
				<TooltipProvider>
					<AskDock
						asks={[ask]}
						threadId={THREAD}
						agent="Claude Code"
						project={project}
					/>
				</TooltipProvider>,
			),
		);
	const answers = () => [
		...container.querySelectorAll<HTMLButtonElement>(
			"[data-ask-answers] button",
		),
	];
	const caps = () =>
		answers().map(
			(b) => b.querySelector('[data-testid="ask-key"]')?.textContent ?? null,
		);
	const alt = (type: "keydown" | "keyup") =>
		act(async () => {
			document.body.dispatchEvent(
				new KeyboardEvent(type, { key: "Alt", bubbles: true }),
			);
		});

	it("stand in the order Decline, Always allow, Approve, and only Decline and Approve have a key", async () => {
		await dock(held());
		expect(
			answers().map((b) => b.getAttribute("aria-label") ?? b.textContent),
		).toEqual(["Decline", "Always allow", "Where to always allow", "Approve"]);
		expect(answers().map((b) => b.getAttribute("aria-keyshortcuts"))).toEqual([
			"Alt+N",
			null,
			null,
			"Alt+Y",
		]);
	});

	it("show the N and Y caps only while Alt is held, and let go on keyup or a window blur", async () => {
		await dock(held());
		expect(caps()).toEqual([null, null, null, null]);
		await alt("keydown");
		expect(caps()).toEqual(["N", null, null, "Y"]);
		await alt("keyup");
		expect(caps()).toEqual([null, null, null, null]);
		await alt("keydown");
		expect(caps()).toEqual(["N", null, null, "Y"]);
		await act(async () => {
			window.dispatchEvent(new Event("blur"));
		});
		expect(caps()).toEqual([null, null, null, null]);
	});

	it.each([
		["a project", "shop", "This exact command in this project"],
		["no project", null, "This exact command in this thread"],
	])(
		"Always allow in %s describes what it covers, outside the card's words, and sends a standing yes",
		async (_case, project, covers) => {
			await dock(held(), project);
			expect(q("ask-dock-always").getAttribute("aria-description")).toBe(
				covers,
			);
			expect(q("ask-dock").textContent).toBe(
				"npm testDeclineAlways allowApprove",
			);
			await act(async () => q("ask-dock-always").click());
			expect(mockAnswerMutate.mock.calls).toEqual([
				[
					{
						id: THREAD,
						askId: "ask-held",
						answer: {
							kind: "permission",
							decision: "approve",
							scope: "always",
						},
					},
				],
			]);
		},
	);

	const where = async () => {
		await act(async () => {
			q("ask-dock-always-where").dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
			);
		});
	};
	const item = (id: string) =>
		document.querySelector<HTMLElement>(
			`[data-testid="ask-dock-always-where-${id}"]`,
		);

	it.each([
		["a project", "This project", "own", "shop", {}],
		["no project", "This thread", "own", null, {}],
		["a project", "This project", "every", "shop", { everywhere: true }],
		["no project", "This thread", "every", null, { everywhere: true }],
	])(
		"in %s the menu offers %s and Every project, and picking %s answers at once",
		async (_case, own, pick, project, more) => {
			await dock(held(), project);
			await where();
			expect([item("own")?.textContent, item("every")?.textContent]).toEqual([
				own,
				"Every project",
			]);
			await act(async () => item(pick)?.click());
			expect(
				mockAnswerMutate.mock.calls.map(([sent]) => sent.answer),
			).toStrictEqual([
				{ kind: "permission", decision: "approve", scope: "always", ...more },
			]);
		},
	);

	it("has no menu where the agent alone holds the yes", async () => {
		const ask = held();
		await dock({
			...ask,
			permission: {
				toolKind: "execute",
				command: "npm test",
				options: [{ optionId: "s", name: "Always", kind: "allow_always" }],
			},
		});
		expect(q("ask-dock-always")).not.toBeNull();
		expect(q("ask-dock-always-where")).toBeNull();
	});

	it("names a sub-agent that asks, linking to it in the thread's panel", async () => {
		await dock(
			held({ kind: "subagent", title: "Explore", sessionId: "sub-7" }),
		);
		expect(q("ask-who").textContent).toBe("Explore");
		expect(q("ask-who").getAttribute("href")).toBe(
			`/threads/${THREAD}?panel=thread&section=sub-agent%3Asub-7`,
		);
		expect(q("ask-dock-who")).toBeNull();
	});

	it("says nothing of who asks when it is the thread's own agent", async () => {
		await dock(held());
		expect(q("ask-who")).toBeNull();
		expect(q("ask-dock-who")).toBeNull();
		expect(q("ask-dock").textContent).not.toContain("Claude Code");
	});
});

describe("a request of several questions", () => {
	const options = (...labels: string[]) =>
		labels.map((label) => ({ id: label.toLowerCase(), label }));
	const several = (over: Partial<PendingAsk> = {}) =>
		baseAsk({
			askId,
			title: "Before the deploy",
			questions: [
				{
					id: "env",
					prompt: "Which environment?",
					multiSelect: false,
					allowOther: true,
					required: true,
					options: options("Dev", "Prod"),
				},
				{
					id: "checks",
					prompt: "Which checks?",
					multiSelect: true,
					allowOther: false,
					required: true,
					options: options("Unit", "Lint"),
				},
				{
					id: "when",
					prompt: "When?",
					multiSelect: false,
					allowOther: false,
					required: true,
					options: options("Now", "Tonight"),
				},
			],
			...over,
		});
	let now = 0;
	let taken = 0;
	let askId = "";
	beforeEach(() => {
		taken += 1;
		askId = `ask-3q-${taken}`;
		now = 1_000;
		vi.spyOn(performance, "now").mockImplementation(() => now);
	});
	afterEach(() => vi.restoreAllMocks());

	const dock = (...asks: PendingAsk[]) =>
		act(async () =>
			root.render(
				<TooltipProvider>
					<DockLeadProvider lead="ask" empty setAskWaiting={() => {}}>
						<AskDock asks={asks} threadId={THREAD} agent="Claude Code" />
						<input data-testid="composer-editor" />
					</DockLeadProvider>
				</TooltipProvider>,
			),
		);
	/** Past the moment in which a press was meant for the question before. */
	const later = () => {
		now += 401;
	};
	const shown = () => q("ask-dock-question");
	const step = () => q("ask-dock-step").textContent;
	const options3 = () => [
		...shown().querySelectorAll<HTMLButtonElement>(
			'[data-testid="ask-dock-option"]',
		),
	];
	const pressed = () => options3().map((o) => o.getAttribute("aria-pressed"));
	const tap = async (at: number) => {
		later();
		await act(async () => options3()[at]?.click());
	};
	const click = async (id: string) => {
		later();
		await act(async () => q(id).click());
	};
	const key = async (k: string, at = "composer-editor") => {
		later();
		await act(async () => {
			q(at).dispatchEvent(
				new KeyboardEvent("keydown", {
					key: k,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
	};
	const off = (id: string) => q<HTMLButtonElement>(id).disabled;
	const sent = () => mockAnswerMutate.mock.calls.map(([a]) => a);

	it("sets the questions side by side in one track, the one on screen live and the others inert", async () => {
		await dock(several());
		expect(step()).toBe("1 of 3");
		expect(
			[...q("ask-dock-track").children].map((f) => [
				f.getAttribute("aria-label"),
				f.getAttribute("data-testid"),
				f.hasAttribute("inert"),
			]),
		).toEqual([
			["Which environment?", "ask-dock-question", false],
			["Which checks?", "ask-dock-question-kept", true],
			["When?", "ask-dock-question-kept", true],
		]);
		expect(q("ask-dock-back").classList.contains("invisible")).toBe(true);
		expect(q("ask-dock-next").textContent).toBe("Next");
		expect(q("ask-dock-submit")).toBeNull();
		expect(q("ask-dock-other")).toBeNull();
	});

	it("goes on by itself on a one-pick question, by Next on a several-pick one, and sends all at the end in one call", async () => {
		await dock(several());
		await tap(1);
		expect(step()).toBe("2 of 3");
		expect(q("ask-dock-back").classList.contains("invisible")).toBe(false);
		expect(off("ask-dock-next")).toBe(false);
		await tap(0);
		await tap(1);
		expect(step()).toBe("2 of 3");
		expect(off("ask-dock-next")).toBe(false);
		await click("ask-dock-next");
		expect(step()).toBe("3 of 3");
		expect(q("ask-dock-next")).toBeNull();
		expect(q("ask-dock-submit").textContent).toBe("Send");
		expect(off("ask-dock-submit")).toBe(false);
		await tap(0);
		expect(step()).toBe("3 of 3");
		expect(sent()).toEqual([]);
		await click("ask-dock-submit");
		expect(sent()).toEqual([
			{
				id: THREAD,
				askId,
				answer: {
					kind: "question",
					answers: {
						env: { options: ["prod"] },
						checks: { options: ["unit", "lint"] },
						when: { options: ["now"] },
					},
				},
			},
		]);
	});

	it("sends nothing while a required question is missing, and brings the first missing one on screen", async () => {
		await dock(several());
		await click("ask-dock-next");
		await click("ask-dock-next");
		await tap(0);
		await click("ask-dock-submit");
		expect(sent()).toEqual([]);
		expect(step()).toBe("1 of 3");
		await tap(0);
		await click("ask-dock-next");
		expect(step()).toBe("3 of 3");
		await click("ask-dock-submit");
		expect(sent()).toEqual([]);
		expect(step()).toBe("2 of 3");
	});

	const optional = () =>
		several({
			questions: several().questions?.map((x) => ({ ...x, required: false })),
		});

	it("leaves a question left blank out of what it sends", async () => {
		await dock(optional());
		await tap(1);
		await click("ask-dock-next");
		await tap(1);
		await click("ask-dock-submit");
		expect(sent()).toEqual([
			{
				id: THREAD,
				askId,
				answer: {
					kind: "question",
					answers: {
						env: { options: ["prod"] },
						when: { options: ["tonight"] },
					},
				},
			},
		]);
	});

	it("sends a decline when every question may be left and all are blank", async () => {
		await dock(optional());
		await click("ask-dock-next");
		await click("ask-dock-next");
		await click("ask-dock-submit");
		expect(sent()).toEqual([
			{ id: THREAD, askId, answer: { kind: "decline" } },
		]);
	});

	it("Back returns to a question with its answers kept", async () => {
		await dock(several());
		await tap(1);
		await tap(1);
		await click("ask-dock-back");
		expect(step()).toBe("1 of 3");
		expect(pressed()).toEqual(["false", "true"]);
		await click("ask-dock-next");
		expect(pressed()).toEqual(["false", "true"]);
	});

	/** A drag or wheel that leaves the track showing question `on`, in a 300 px wide card. */
	const swipe = async (on: number) => {
		const track = q("ask-dock-track");
		Object.defineProperty(track, "clientWidth", {
			value: 300,
			configurable: true,
		});
		Object.defineProperty(track, "scrollLeft", {
			value: on * 300,
			writable: true,
			configurable: true,
		});
		await act(async () => {
			track.dispatchEvent(new Event("scroll"));
		});
	};
	const rest = (ms: number) =>
		act(async () => {
			vi.advanceTimersByTime(ms);
		});

	it("takes the step the track stops on, 100 ms after the last scroll", async () => {
		await dock(several());
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await swipe(1);
		await rest(99);
		expect(step()).toBe("1 of 3");
		await swipe(2);
		await rest(99);
		expect(step()).toBe("1 of 3");
		await rest(1);
		expect(step()).toBe("3 of 3");
		expect(shown().getAttribute("aria-label")).toBe("When?");
		vi.useRealTimers();
	});

	it("drops a press within 400 ms of the track stopping on another question", async () => {
		await dock(several());
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await swipe(1);
		await rest(100);
		now += 399;
		await act(async () => options3()[0]?.click());
		expect(pressed()).toEqual(["false", "false"]);
		now += 2;
		await act(async () => options3()[0]?.click());
		expect(pressed()).toEqual(["true", "false"]);
		vi.useRealTimers();
	});

	it("number keys pick from the question on screen and Enter goes on, from the empty message box", async () => {
		await dock(several());
		await key("2");
		expect(step()).toBe("2 of 3");
		await key("2");
		expect(pressed()).toEqual(["false", "true"]);
		await key("Enter");
		expect(step()).toBe("3 of 3");
		await key("1");
		await key("Enter");
		expect(sent().map((a) => a.answer)).toEqual([
			{
				kind: "question",
				answers: {
					env: { options: ["prod"] },
					checks: { options: ["lint"] },
					when: { options: ["now"] },
				},
			},
		]);
	});

	it.each([
		["a press on an option", () => act(async () => options3()[0]?.click())],
		[
			"a number key",
			() =>
				act(async () => {
					q("composer-editor").dispatchEvent(
						new KeyboardEvent("keydown", { key: "1", bubbles: true }),
					);
				}),
		],
	])(
		"%s within 400 ms of moving to another question does nothing, and works after",
		async (_case, answer) => {
			await dock(several());
			await tap(0);
			now += 399;
			await answer();
			expect(pressed()).toEqual(["false", "false"]);
			now += 2;
			await answer();
			expect(pressed()).toEqual(["true", "false"]);
		},
	);

	it("Next within 400 ms of moving to another question does nothing", async () => {
		await dock(
			several({
				questions: several().questions?.map((x) => ({
					...x,
					required: false,
				})),
			}),
		);
		await click("ask-dock-next");
		now += 399;
		await act(async () => q("ask-dock-next").click());
		expect(step()).toBe("2 of 3");
	});

	it("Back within 400 ms of moving to another question does nothing", async () => {
		await dock(several());
		await tap(0);
		now += 399;
		await act(async () => q("ask-dock-back").click());
		expect(step()).toBe("2 of 3");
	});

	it("Skip all within 400 ms of moving to another question does nothing", async () => {
		await dock(
			several({
				source: { kind: "tool", tool: "pl_ask_user", requestId: "r-1" },
			}),
		);
		await tap(0);
		now += 399;
		await act(async () => q("ask-dock-decline").click());
		expect(sent()).toEqual([]);
	});

	it("keeps the step and the answers when folded and shown again, and when paged to another ask and back", async () => {
		const other = command("ask-other", "2026-11-11T11:00:00.000Z");
		await dock(several(), other);
		await tap(1);
		await tap(0);
		await click("ask-dock-reply");
		expect(q("ask-dock-question")).toBeNull();
		await act(async () =>
			q("ask-dock-hidden").querySelector("button")?.click(),
		);
		expect(step()).toBe("2 of 3");
		expect(pressed()).toEqual(["true", "false"]);
		const page = (name: string) =>
			act(async () =>
				container.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.click(),
			);
		await page("Next ask");
		expect(q("ask-dock").dataset.askId).toBe("ask-other");
		await page("Previous ask");
		expect(step()).toBe("2 of 3");
		expect(pressed()).toEqual(["true", "false"]);
		await click("ask-dock-back");
		expect(pressed()).toEqual(["false", "true"]);
	});

	it("reads Skip all when every question may be left, and declines the request", async () => {
		await dock(
			several({
				questions: several().questions?.map((x) => ({
					...x,
					required: false,
				})),
			}),
		);
		expect(q("ask-dock-decline").textContent).toBe("Skip all");
		await click("ask-dock-decline");
		expect(sent().map((a) => a.answer)).toEqual([{ kind: "decline" }]);
	});

	it("offers no skip when an agent needs an answer", async () => {
		await dock(several());
		expect(q("ask-dock-decline")).toBeNull();
	});
});
