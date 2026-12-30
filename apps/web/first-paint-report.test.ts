// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import {
	entryAfterFrame,
	firstPaintReport,
	preloadHints,
} from "./first-paint-report";

/** One output of a fake client build. */
const chunk = (
	fileName: string,
	modules: Record<string, string>,
	over: object = {},
) => ({
	type: "chunk",
	fileName,
	name: fileName,
	code: Object.values(modules).join("\n"),
	isEntry: false,
	imports: [] as string[],
	moduleIds: Object.keys(modules),
	modules: Object.fromEntries(
		Object.entries(modules).map(([id, code]) => [
			id,
			{ code, renderedLength: code.length, renderedExports: [] },
		]),
	),
	...over,
});
const ROUTES = "/repo/apps/web/src/routes/_authenticated";
const page = (path: string) => `${ROUTES}${path}.tsx?tsr-split=component`;
const DIFF = "/repo/apps/web/src/components/thread/diff/DiffSurface.tsx";

/** A whole build: the entry, the shell and each page's own chunk. */
const whole = () => [
	chunk("entry.js", { "/repo/apps/web/src/main.tsx": "e()" }, { isEntry: true, imports: ["shell.js"] }),
	chunk("shell.js", { [page("")]: "s()" }, { name: "shell" }),
	chunk("home.js", { [page("/index")]: "h()", [page("/new")]: "n()" }),
	chunk("thread.js", { [page("/threads/$id")]: "t()" }),
	chunk("diff.js", { [DIFF]: "d()" }),
];

const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** What the plugin writes for a build of `chunks`. */
function reportOf(chunks: ReturnType<typeof chunk>[]) {
	const dist = mkdtempSync(join(tmpdir(), "pl-first-paint-"));
	made.push(dist);
	const generate = firstPaintReport(dist)[0]?.generateBundle as unknown as (
		this: object,
		options: object,
		bundle: object,
	) => void;
	generate.call(
		{ getModuleInfo: () => null, getModuleIds: () => [] },
		{},
		Object.fromEntries(chunks.map((c) => [c.fileName, c])),
	);
	return JSON.parse(readFileSync(join(dist, "first-paint.json"), "utf8"));
}

describe("the first-paint report", () => {
	it("measures every page of a whole build and misses nothing", () => {
		const report = reportOf(whole());
		expect(report.missing).toEqual([]);
		expect(
			Object.entries(report.pages).map(([name, p]) => [
				name,
				(p as { files: number }).files,
			]),
		).toEqual([
			["home", 3],
			["thread", 3],
			["diff", 4],
		]);
		const gz = (...of: number[]) =>
			of.reduce((n, i) => n + gzipSync(whole()[i]?.code ?? "").length, 0);
		expect(
			Object.values(report.pages).map((p) => (p as { bytes: number }).bytes),
		).toEqual([gz(0, 1, 2), gz(0, 1, 3), gz(0, 1, 3, 4)]);
	});

	it("lets a page load any library, and counts its bytes", () => {
		const chunks = whole();
		const before = reportOf(chunks).pages.thread.bytes;
		const lib = chunk("lib.js", {
			"/repo/node_modules/@ui-sdk/react/dist/toast.js": "toast()",
			"/repo/packages/wire/dist/providers/code-hosts.js": "hosts()",
			"/repo/apps/web/src/components/agent/AgentPicker.tsx": "picker()",
		});
		chunks[3]?.imports.push("lib.js");
		const report = reportOf([...chunks, lib]);
		expect(report.missing).toEqual([]);
		expect(report).not.toHaveProperty("forbidden");
		expect(report.pages.thread.bytes - before).toBe(
			gzipSync(lib.code).length,
		);
	});

	it("names a page's route that no chunk holds", () => {
		const report = reportOf(whole().filter((c) => c.fileName !== "diff.js"));
		expect(report.missing).toEqual([
			"diff: no chunk holds [\\\\/]thread[\\\\/]diff[\\\\/]DiffSurface\\.tsx$",
		]);
	});

	it("names an imported file the build does not hold", () => {
		const chunks = whole();
		chunks[2]?.imports.push("gone.js");
		expect(reportOf(chunks).missing).toEqual([
			"home: gone.js is not in the build",
		]);
	});

	it("names a build with no shell, whose registry share would read as 0", () => {
		const chunks = whole().map((c) =>
			c.name === "shell" ? { ...c, name: "layout" } : c,
		);
		expect(reportOf(chunks).missing).toEqual([
			"shell: no chunk has this name",
		]);
	});
});

const ENTRY =
	'<script type="module" crossorigin src="/assets/index-a.js"></script>';
const SHELL =
	'<link rel="modulepreload" crossorigin href="/assets/shell-b.js">';
const FRAME = '<div id="root"></div><div id="boot">frame</div>';

it("puts the entry's script once, after the boot frame, and leaves the preloads in the head", () => {
	expect(
		entryAfterFrame(
			`<head>${ENTRY}${SHELL}</head><body>${FRAME}</body></html>`,
		),
	).toBe(`<head>${SHELL}</head><body>${FRAME}${ENTRY}</body></html>`);
});

it("keeps the landing page's own preloads in the head when the entry moves", () => {
	const html = entryAfterFrame(
		preloadHints(`<head>${ENTRY}${SHELL}</head><body>${FRAME}</body>`, {
			home: ["assets/home-c.js", "assets/shell-b.js"],
		}),
	);
	const [head, body] = html.split("</head>");
	expect(head).toContain('["/assets/home-c.js"]');
	expect(body).toBe(`<body>${FRAME}${ENTRY}</body>`);
});

it("refuses a page with no entry script", () => {
	expect(() => entryAfterFrame(`<body>${FRAME}</body>`)).toThrow(
		"index.html has no module script or no body to end with it",
	);
});
