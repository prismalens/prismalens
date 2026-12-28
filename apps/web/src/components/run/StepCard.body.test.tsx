// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { DIFF_THEMES } from "@/components/thread/diff/diff-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { shellLang } from "@/lib/highlight";
import { ThemeProvider } from "@/lib/providers/theme-provider";
import type { AskRecord } from "@/lib/run-asks";
import * as cleaner from "@/lib/static-page";
import { DrawnPage } from "./artifact-lazy";
import { deriveSteps, type RunStep } from "./run-steps";
import { StepCard } from "./StepCard";
import { ChangeView } from "./step-views";

vi.mock("@/lib/terminal/use-terminal-availability", () => ({
	useTerminalAvailability: () => undefined,
}));

// The real cleaner, watched: it needs a browser's parser to drop anything.
vi.mock("@/lib/static-page", async (original) => {
	const actual = await original<typeof cleaner>();
	return { ...actual, staticPage: vi.fn(actual.staticPage) };
});

// The first load of the highlighter is slow: no single case pays for it.
beforeAll(async () => {
	// The page's code loads on first use; artifact-lazy.test.tsx covers that wait.
	await DrawnPage.preload(true);
	const { getSharedHighlighter } = await import("@pierre/diffs");
	await getSharedHighlighter({
		themes: Object.values(DIFF_THEMES),
		langs: ["bash", "ps1", "typescript", "json", "html"],
		preferredHighlighter: "shiki-js",
	});
}, 300_000);

const writeText = vi.fn().mockResolvedValue(undefined);
const cleanups: (() => void)[] = [];
beforeEach(() => {
	writeText.mockClear();
	Object.defineProperty(navigator, "clipboard", {
		value: { writeText },
		configurable: true,
	});
});
afterEach(() => {
	for (const c of cleanups.splice(0)) c();
});

const plain: RunStep = {
	n: 1,
	callId: "c1",
	title: "make check",
	command: "make check",
	kind: "command",
	shell: true,
	verb: "Ran",
	ok: true,
	unfinished: false,
	output: "all good",
	at: "",
	took: null,
	input: null,
};

type Rest = (() => Promise<void>) | null;

function mount(step: RunStep, open = true, rest?: Rest, ask?: AskRecord) {
	const host = document.createElement("ul");
	document.body.append(host);
	const root = createRoot(host);
	cleanups.push(() => {
		act(() => root.unmount());
		host.remove();
	});
	const render = async (next: RunStep, isOpen: boolean, load?: Rest) =>
		act(async () =>
			root.render(
				<ThemeProvider>
					<TooltipProvider>
						<StepCard
							step={next}
							open={isOpen}
							onToggle={() => {}}
							rest={load}
							ask={ask}
						/>
					</TooltipProvider>
				</ThemeProvider>,
			),
		);
	const q = (id: string) =>
		host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const region = (name: string) =>
		host.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
	const names = () =>
		Array.from(host.querySelectorAll("section"), (s) =>
			s.getAttribute("aria-label"),
		);
	const button = (label: string) =>
		Array.from(host.querySelectorAll("button")).find(
			(b) => b.textContent === label,
		);
	const copy = (block: string) =>
		act(async () => {
			const el = host.querySelector<HTMLButtonElement>(
				`[data-block="${block}"] [data-testid="block-copy"]`,
			);
			if (!el) throw new Error(`No Copy on ${block}`);
			el.click();
		});
	const ready = render(step, open, rest);
	return { host, q, region, names, button, copy, render, ready };
}

async function draw(...args: Parameters<typeof mount>) {
	const drawn = mount(...args);
	await drawn.ready;
	return drawn;
}

/** A call as the page derives its step; no result when `ok` is null. */
function called(
	name: string,
	args: Record<string, unknown>,
	ok: boolean | null = true,
	result: { preview?: string; cut?: true } = {},
) {
	const base = {
		runId: "run-1",
		branchId: "main",
		path: [] as string[],
		ts: "2026-01-05T10:00:00.000Z",
	};
	const events: CanonicalEvent[] = [
		{
			...base,
			seq: 1,
			kind: "agent_step",
			label: null,
			text: "",
			toolCalls: [{ toolCallId: "c1", name, args }],
		},
	];
	if (ok !== null)
		events.push({
			...base,
			seq: 2,
			kind: "tool_result",
			label: null,
			result: {
				toolCallId: "c1",
				name,
				ok,
				source: name,
				preview: ok ? "Done." : "Could not write",
				...result,
			},
		});
	const [step] = deriveSteps(events);
	return step as RunStep;
}

describe("an opened command", () => {
	it("is a box named Command with a capped height and its own scrolling, its text and Copy exactly the command", async () => {
		const command = `printf '%s' "$HOME" --flag value\n${"echo x\n".repeat(30)}echo end`;
		const d = await draw({ ...plain, command });
		const box = d.region("Command");
		expect(box?.dataset.testid).toBe("step-region");
		expect(box?.className.split(" ")).toEqual(
			expect.arrayContaining(["max-h-72", "overflow-auto"]),
		);
		expect(box?.querySelector("code")?.textContent).toBe(command);
		expect(d.host.textContent).not.toContain("Show all");
		await d.copy("command");
		expect(writeText.mock.calls).toEqual([[command]]);
	});

	it.each([
		["a bash", 'if true; then echo "hi"; fi'],
		["a PowerShell", 'Get-ChildItem -Path "src" | Where-Object { $_ }'],
	])(
		"colours %s command, and keeps its text",
		async (_case, command) => {
			const d = await draw({ ...plain, command });
			const code = () => d.region("Command")?.querySelector("code");
			await vi.waitFor(
				() =>
					expect(
						code()?.querySelectorAll('span[style*="color"]').length,
					).toBeGreaterThan(1),
				{ timeout: 60_000 },
			);
			expect(code()?.textContent).toBe(command);
		},
		90_000,
	);

	it.each([
		["Get-ChildItem -Path .", "ps1"],
		["echo $env:HOME", "ps1"],
		["ls -la | grep get-child", "bash"],
	])("reads %s as %s", (command, lang) => {
		expect(shellLang(command)).toBe(lang);
	});
});

describe("an opened call's output", () => {
	it("is a box named Output in plain text", async () => {
		const d = await draw({ ...plain, output: "const a = 1\nif (a) {}" });
		expect(d.names()).toEqual(["Command", "Output"]);
		const out = d
			.region("Output")
			?.querySelector('[data-testid="step-output"]');
		expect(out?.textContent).toBe("const a = 1\nif (a) {}");
		expect(out?.children).toHaveLength(0);
	});

	it("lays out one line of JSON and copies the original", async () => {
		const output = '{"up":true,"pods":[1,2]}';
		const d = await draw({ ...plain, output });
		expect(d.q("step-output")?.textContent).toBe(
			'{\n  "up": true,\n  "pods": [\n    1,\n    2\n  ]\n}',
		);
		await d.copy("tool.output");
		expect(writeText.mock.calls).toEqual([[output]]);
	});

	it("is named Error for a failed call and opens scrolled to its end", async () => {
		const was = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			"scrollHeight",
		);
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get: () => 900,
		});
		cleanups.push(() => {
			if (was)
				Object.defineProperty(HTMLElement.prototype, "scrollHeight", was);
			else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
		});
		const bad = await draw({ ...plain, ok: false, output: "a\nb\nboom" });
		expect(bad.names()).toEqual(["Command", "Error"]);
		expect(bad.region("Error")?.scrollTop).toBe(900);
		const good = await draw(plain);
		expect(good.region("Output")?.scrollTop).toBe(0);
	});

	it("names a numbered read File, the numbers in the margin and out of what Copy takes", async () => {
		const d = await draw({
			...plain,
			shell: false,
			kind: "file",
			node: "read",
			path: "src/a.ts",
			output: "12\tconst a = 1\n13\tconst b = 2",
		});
		expect(d.names()).toEqual(["File"]);
		const rows = Array.from(d.q("step-output")?.children ?? []);
		expect(rows.map((r) => r.children[0]?.textContent)).toEqual(["12", "13"]);
		expect(rows.map((r) => r.children[1]?.textContent)).toEqual([
			"const a = 1",
			"const b = 2",
		]);
		await d.copy("tool.output");
		expect(writeText.mock.calls).toEqual([["const a = 1\nconst b = 2"]]);
	});

	const long = `${"abcdefghij0123456789\n".repeat(199)}abc`;
	it.each([
		["a cut output", `${long}…`, { cut: true as const }, "200"],
		["one that reads short once tidied", "a\nb…", { cut: true as const }, "2"],
		["a long whole output ending in an ellipsis", `${long}…`, {}, null],
	])(
		"says how much was kept only for a cut one: %s",
		async (_case, preview, cut, lines) => {
			const d = await draw(
				called("Bash", { command: "make" }, true, { preview, ...cut }),
			);
			const text = d.host.textContent ?? "";
			expect(
				/only the first (\d+) lines were kept/.exec(text)?.[1] ?? null,
			).toBe(lines);
		},
	);

	it("moves a failed call's one-line output to its end again once the rest is in", async () => {
		const was = Object.getOwnPropertyDescriptor(
			HTMLElement.prototype,
			"scrollHeight",
		);
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get(this: HTMLElement) {
				return (this.textContent ?? "").length;
			},
		});
		cleanups.push(() => {
			if (was)
				Object.defineProperty(HTMLElement.prototype, "scrollHeight", was);
			else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
		});
		const failed = { ...plain, ok: false };
		const d = await draw({ ...failed, output: "x".repeat(50) });
		expect(d.region("Error")?.scrollTop).toBe(50);
		await d.render({ ...failed, output: "x".repeat(400) }, true);
		expect(d.region("Error")?.scrollTop).toBe(400);
	});
});

describe("an opened file step", () => {
	it("names an edit Change", async () => {
		const d = await draw(
			called("edit", {
				path: "src/a.ts",
				old_string: "one",
				new_string: "two",
			}),
		);
		expect(d.names()).toEqual(["Change"]);
		expect(
			d.region("Change")?.querySelector('[data-testid="step-change"]'),
		).toBe(d.q("step-change"));
		expect(
			Array.from(d.q("step-change")?.children ?? [], (c) => c.textContent),
		).toEqual(["-one", "+two"]);
	});

	it("draws each line whole after an empty one sent with no leading space", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		cleanups.push(() => {
			act(() => root.unmount());
			host.remove();
		});
		await act(async () =>
			root.render(
				<ThemeProvider>
					<TooltipProvider>
						<ChangeView text={" a\n\n+const x = 1;\n+done"} />
					</TooltipProvider>
				</ThemeProvider>,
			),
		);
		const rows = host.querySelector('[data-testid="step-change"]')?.children;
		expect(
			Array.from(rows ?? [], (r) =>
				Array.from(r.children, (c) => c.textContent),
			),
		).toEqual([
			[" ", "a"],
			[" ", ""],
			["+", "const x = 1;"],
			["+", "done"],
		]);
	});

	it("shows a whole-file write as New file, numbered in the margin with no plus signs", async () => {
		const d = await draw(
			called("write", { path: "src/a.ts", content: "one\ntwo\n" }),
		);
		expect(d.names()).toEqual(["New file"]);
		const rows = Array.from(d.q("step-change")?.children ?? []);
		expect(rows.map((r) => r.children[0]?.textContent)).toEqual(["1", "2"]);
		expect(rows.map((r) => r.children[1]?.textContent)).toEqual(["one", "two"]);
	});
});

const PAGE = "<script>alert(1)</script><h1>Latency</h1>";

describe("an opened step that made a page", () => {
	it.each([
		["an HTML file written", "write", { path: "r.html", content: PAGE }],
		["a tool given html", "show_widget", { html: PAGE }],
	])(
		"shows %s as a sandboxed Page with Preview and Code",
		async (_case, name, args) => {
			const d = await draw(called(name, args));
			expect(d.host.textContent).toContain("Page");
			expect(d.button("Preview")?.getAttribute("aria-pressed")).toBe("true");
			const frame = d.q("step-page");
			expect(frame?.tagName).toBe("IFRAME");
			expect(frame?.getAttribute("sandbox")).toBe("");
			expect(frame?.getAttribute("srcdoc")).toContain("Latency");
			expect(frame?.getAttribute("srcdoc")).toContain("default-src 'none'");
			await act(async () => d.button("Code")?.click());
			expect(d.q("step-page")).toBeNull();
			expect(
				Array.from(
					d.q("step-page-code")?.children ?? [],
					(r) => r.children[1]?.textContent,
				),
			).toEqual([PAGE]);
		},
	);

	it("draws what the cleaner returns, not the page as written", async () => {
		vi.mocked(cleaner.staticPage).mockReturnValueOnce({
			html: "<p>cleaned</p>",
			leftOut: ["scripts"],
		});
		const d = await draw(called("show_widget", { html: PAGE }));
		expect(vi.mocked(cleaner.staticPage)).toHaveBeenLastCalledWith(PAGE);
		const drawn = d.q("step-page")?.getAttribute("srcdoc");
		expect(drawn).toContain("<p>cleaned</p>");
		expect(drawn).not.toContain("alert(1)");
		expect(d.q("artifact-left-out")?.textContent).toBe(
			"Left out of this page: scripts.",
		);
	});

	const denied: AskRecord = {
		askId: "a1",
		title: "write",
		detail: "r.html",
		input: null,
		server: null,
		at: "2026-01-05T10:00:00.000Z",
		clamped: false,
		state: "denied",
	};
	it.each([
		["failed", false, undefined],
		["was denied", null, denied],
	])("shows no page for a call that %s", async (_case, ok, ask) => {
		const d = await draw(
			called("write", { path: "r.html", content: PAGE }, ok),
			true,
			undefined,
			ask,
		);
		expect(d.q("step-body")?.tagName).toBe("DIV");
		expect(d.q("step-page")).toBeNull();
		expect(d.button("Preview")).toBeUndefined();
		expect(d.button("Code")).toBeUndefined();
	});
});

describe("an opened call's input", () => {
	const tool: RunStep = { ...plain, shell: false, output: "ok" };

	it("is a box named Asked with, each value under its name", async () => {
		const d = await draw({
			...tool,
			input: '{"service":"api","limit":5,"tags":["a","b"]}',
		});
		const box = d.region("Asked with");
		expect(
			Array.from(box?.querySelectorAll("dt") ?? [], (e) => e.textContent),
		).toEqual(["service", "limit", "tags"]);
		expect(
			Array.from(box?.querySelectorAll("dd") ?? [], (e) => e.textContent),
		).toEqual(["api", "5", "a, b"]);
	});

	it("shows input that does not parse as it was sent", async () => {
		const input = '{"service":"api","query":"sum(rate(…';
		const d = await draw({ ...tool, input });
		expect(
			d.region("Asked with")?.querySelector('[data-testid="step-input"]')
				?.textContent,
		).toBe(input);
	});
});

describe("an opened step the page holds only part of", () => {
	const retry = "Couldn't load the rest. Retry";

	it("asks for the rest once by itself and says it is loading", async () => {
		const first = vi.fn(() => new Promise<void>(() => {}));
		const d = await draw(plain, true, first);
		const later = vi.fn(() => new Promise<void>(() => {}));
		await d.render(plain, true, later);
		expect(first).toHaveBeenCalledTimes(1);
		expect(later).toHaveBeenCalledTimes(0);
		expect(d.host.textContent).toContain("Loading the rest…");
	});

	it("offers Retry after a failure, which asks again", async () => {
		const load = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("offline"))
			.mockReturnValue(new Promise<void>(() => {}));
		const d = await draw(plain, true, load);
		expect(d.q("show-full-output")?.textContent).toBe(retry);
		expect(d.host.textContent).not.toContain("Loading the rest…");
		await act(async () => d.button(retry)?.click());
		expect(load).toHaveBeenCalledTimes(2);
		expect(d.host.textContent).toContain("Loading the rest…");
		expect(d.q("show-full-output")).toBeNull();
	});

	it("asks for nothing while closed", async () => {
		const load = vi.fn(() => Promise.resolve());
		const d = await draw(plain, false, load);
		expect(load).toHaveBeenCalledTimes(0);
		expect(d.host.textContent).not.toContain("Loading the rest…");
	});
});
