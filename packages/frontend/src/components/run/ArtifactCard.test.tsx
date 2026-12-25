// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Artifact, CanonicalEvent } from "@prismalens/contracts";
import {
	ARTIFACT_HTML_CHARS,
	ArtifactSchema,
} from "@prismalens/contracts/schemas";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveHtml } from "@/lib/download";
import { deriveTranscript } from "@/lib/investigation-events";
import { NO_FETCH } from "@/lib/static-page";
import { ArtifactCard } from "./ArtifactCard";

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/download", async (original) => ({
	...(await original<typeof import("@/lib/download")>()),
	saveHtml: vi.fn(),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	vi.mocked(saveHtml).mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
	document.documentElement.classList.remove("dark");
});

const artifact: Artifact = {
	id: "a1",
	title: "Pool timeline",
	html: "<h1>Pool</h1><p>full at 01:05</p>",
	at: "2026-10-10T01:05:00.000Z",
};

const mount = async (a: Artifact) =>
	act(async () => root.render(<ArtifactCard artifact={a} />));

describe("ArtifactCard", () => {
	it("draws a page at the Unicode code point cap inline and larger", async () => {
		const html = `<p>${"🌙".repeat(ARTIFACT_HTML_CHARS - 7)}</p>`;
		const page = ArtifactSchema.parse({ ...artifact, html });
		expect(
			ArtifactSchema.safeParse({ ...page, html: `${html}x` }).success,
		).toBe(false);
		await mount(page);
		expect(
			container.querySelector("iframe")?.getAttribute("srcdoc")?.endsWith(html),
		).toBe(true);
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="artifact-open"]')
				?.click(),
		);
		const larger = document.querySelector(
			'[data-testid="artifact-frame-larger"]',
		);
		expect(larger?.getAttribute("srcdoc")?.endsWith(html)).toBe(true);
	});

	it("draws the title and the page in a frame that allows nothing", async () => {
		await mount(artifact);
		expect(container.textContent).toContain("Pool timeline");
		const frame = container.querySelector("iframe");
		expect(frame?.getAttribute("sandbox")).toBe("");
		expect(frame?.getAttribute("title")).toBe("Pool timeline");
		const doc = frame?.getAttribute("srcdoc") ?? "";
		expect(doc).toBe(NO_FETCH + artifact.html);
	});

	const DARK_TEXT = "<style>body{color:#1a1a1a}</style><h1>Pool</h1>";
	const OWN_DARK = "<style>:root{color-scheme:light dark}</style><h1>Pool</h1>";
	it.each([
		["no colours", artifact.html, "light", "light"],
		["dark text only", DARK_TEXT, "light", "light"],
		["its own dark side", OWN_DARK, "light", "dark"],
	])(
		"gives a page with %s the scheme it was written for, inline and larger",
		async (_, html, inLight, inDark) => {
			const schemes = () =>
				["artifact-frame", "artifact-frame-larger"].map(
					(id) =>
						document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.style
							.colorScheme,
				);
			await mount({ ...artifact, html });
			await act(async () =>
				container
					.querySelector<HTMLButtonElement>('[data-testid="artifact-open"]')
					?.click(),
			);
			expect(schemes()).toEqual([inLight, inLight]);
			await act(async () => {
				document.documentElement.classList.add("dark");
				await new Promise((r) => setTimeout(r, 0));
			});
			expect(schemes()).toEqual([inDark, inDark]);
		},
	);

	it("Open larger opens a dialog with a second sandboxed frame", async () => {
		await mount(artifact);
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="artifact-open"]')
				?.click(),
		);
		const big = document.querySelector('[data-testid="artifact-frame-larger"]');
		expect(big?.getAttribute("sandbox")).toBe("");
		expect(big?.getAttribute("srcdoc")).toContain(artifact.html);
		expect(document.querySelectorAll("iframe")).toHaveLength(2);
	});

	it.each([
		["empty", "  "],
		["too long", "x".repeat(ARTIFACT_HTML_CHARS + 1)],
	])("says so instead of a frame when the page is %s", async (_, html) => {
		await mount({ ...artifact, html });
		expect(container.querySelector("iframe")).toBeNull();
		expect(
			container.querySelector('[data-testid="state-problem"]'),
		).not.toBeNull();
		expect(container.querySelector('[data-testid="artifact-open"]')).toBeNull();
	});
});

describe("saving a page from the card", () => {
	const press = (selector: string) =>
		act(async () =>
			container.querySelector<HTMLButtonElement>(selector)?.click(),
		);
	const problem = () =>
		container.querySelector('[data-testid="state-problem"]');

	it("shows nothing when the person cancels", async () => {
		vi.mocked(saveHtml).mockResolvedValue(false);
		await mount(artifact);
		await press('[data-testid="artifact-save"]');
		expect(vi.mocked(saveHtml).mock.calls.map((c) => c[0])).toEqual([
			"Pool timeline.html",
		]);
		expect(problem()).toBeNull();
		expect(container.textContent).not.toContain("Couldn’t save");
	});

	it("says a failed save in the card, and Retry saves again", async () => {
		vi.mocked(saveHtml)
			.mockRejectedValueOnce(new Error("disk full"))
			.mockResolvedValue(true);
		await mount(artifact);
		await press('[data-testid="artifact-save"]');
		expect(problem()?.textContent).toContain(
			"Couldn’t save this page. Try again, or pick another folder.",
		);
		const retry = [...(problem()?.querySelectorAll("button") ?? [])].find(
			(b) => b.textContent === "Retry",
		);
		await act(async () => retry?.click());
		const calls = vi.mocked(saveHtml).mock.calls;
		expect(calls).toHaveLength(2);
		expect(calls[1]).toEqual(calls[0]);
		expect(calls[1]?.[0]).toBe("Pool timeline.html");
		expect(calls[1]?.[1]).toContain("<iframe");
		expect(problem()).toBeNull();
	});
});

describe("an artifact in the transcript", () => {
	const base = (seq: number, s: number) => ({
		runId: "00000000-0000-4000-8000-000000000001",
		branchId: "run",
		path: [],
		seq,
		ts: new Date(Date.UTC(2026, 9, 10, 1, 5, s)).toISOString(),
	});
	const step = (seq: number, s: number, text: string): CanonicalEvent => ({
		kind: "agent_step",
		...base(seq, s),
		text,
		toolCalls: [],
	});

	it("lands at the seq it was published, between the prose around it", () => {
		const items = deriveTranscript([
			step(1, 0, "Looking"),
			{ kind: "artifact_published", ...base(2, 1), artifact },
			step(3, 2, "Done"),
		]);
		expect(items.map((i) => i.kind)).toEqual(["prose", "artifact", "prose"]);
		const at = items[1];
		expect(at?.kind === "artifact" && at.artifact.id).toBe("a1");
		expect(at?.kind === "artifact" && at.at).toBe(`${base(2, 1).branchId}:2`);
	});

	it("offers Open beside the chat only with a panel, and hands over the button", async () => {
		await mount(artifact);
		expect(
			container.querySelector('[data-testid="artifact-open-beside"]'),
		).toBeNull();
		const onOpenBeside = vi.fn();
		await act(async () =>
			root.render(
				<ArtifactCard artifact={artifact} onOpenBeside={onOpenBeside} />,
			),
		);
		const button = container.querySelector<HTMLButtonElement>(
			'[data-testid="artifact-open-beside"]',
		);
		expect(button?.getAttribute("aria-label")).toBe(
			"Open Pool timeline beside the chat",
		);
		await act(async () => button?.click());
		expect(onOpenBeside).toHaveBeenCalledExactlyOnceWith(button);
	});
});
