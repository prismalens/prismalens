// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The release-notes formatter at its exports and its CLI, on small bodies in release-please's
// shape and on v0.5.6's real body (#1238).
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	SMART_APP_CONTROL_NOTE,
	UNSIGNED_NOTES,
} from "./release-artifacts.mjs";
import {
	buildInstallTable,
	extractChangelog,
	formatReleaseNotes,
	GITHUB_DOWNLOAD_BASE,
	MAX_HIGHLIGHTS,
	parseChangelog,
	pickHighlights,
} from "./release-notes.mjs";

const FIXTURE = JSON.parse(
	readFileSync(
		new URL("./fixtures/release-v0.5.6.json", import.meta.url),
		"utf8",
	),
);
const SCRIPT = fileURLToPath(new URL("./release-notes.mjs", import.meta.url));
const GH = "https://github.com/prismalens/prismalens/releases/download/v0.5.7";

/** One changelog bullet as release-please writes it, commit link last. */
const bullet = (scope, text) =>
	`* ${scope ? `**${scope}:** ` : ""}${text} ([abcdef1](https://example.test/commit/abcdef1))`;

const changelog = ({ features = [], fixes = [], perf = [] }) =>
	[
		"## [0.5.7](https://example.test/compare/v0.5.6...v0.5.7) (2026-12-02)",
		...[
			["Features", features],
			["Bug Fixes", fixes],
			["Performance Improvements", perf],
		].flatMap(([title, lines]) =>
			lines.length ? ["", `### ${title}`, "", ...lines] : [],
		),
	].join("\n");

const NOTES = [
	`- Windows: ${UNSIGNED_NOTES.win32}`,
	`- ${SMART_APP_CONTROL_NOTE}`,
	`- macOS: ${UNSIGNED_NOTES.darwin}`,
];

/** The table of a release with every asset: one installer per OS. */
const tableFor = (base, version = "0.5.7") =>
	[
		"### Install",
		"",
		"| OS | Installer |",
		"|---|---|",
		`| Windows | [x64 installer](${base}/PrismaLens-Setup-${version}-win-x64-unsigned.exe) |`,
		`| macOS | [Apple silicon](${base}/PrismaLens-${version}-mac-arm64-unsigned.dmg) |`,
		`| Linux | [Debian/Ubuntu x64](${base}/prismalens-app_${version}_amd64-unsigned.deb) |`,
		"",
		...NOTES,
		"",
		`npm (Node 24+): \`npm install -g prismalens\` · Checksums: [SHA256SUMS](${base}/SHA256SUMS)`,
	].join("\n");

const visibleOf = (markdown) => markdown.split("\n\n<details>")[0];

test("the download base and the highlight cap are the published ones", () => {
	assert.deepEqual(
		[GITHUB_DOWNLOAD_BASE, MAX_HIGHLIGHTS],
		["https://github.com/prismalens/prismalens/releases/download", 8],
	);
});

test("the body is the version line, the install table, the highlights, the remainder and the collapsed changelog, in that order", () => {
	const body = changelog({
		features: [bullet("cli", "add a flag")],
		fixes: [bullet("desktop", "quit from the tray")],
		perf: [bullet("frontend", "load faster")],
	});
	const result = formatReleaseNotes({ version: "v0.5.7", body });
	assert.equal(
		result.markdown,
		[
			"**v0.5.7** · 2026-12-02 · 1 feature, 1 fix",
			"",
			tableFor(GH),
			"",
			"### Highlights",
			"",
			"- **cli:** Add a flag",
			"- **desktop:** Quit from the tray",
			"",
			"Plus 1 more change in the full changelog below.",
			"",
			"<details>",
			"<summary>Full changelog</summary>",
			"",
			body,
			"",
			"</details>",
			"",
		].join("\n"),
	);
});

test("the version line counts several features and fixes in the plural and takes an explicit date over the heading's", () => {
	const body = changelog({
		features: [bullet("cli", "a"), bullet("cli", "b")],
		fixes: [bullet("cli", "c"), bullet("cli", "d")],
	});
	const result = formatReleaseNotes({
		version: "0.5.7",
		date: "2027-01-09",
		body,
	});
	assert.equal(
		result.markdown.split("\n")[0],
		"**v0.5.7** · 2027-01-09 · 2 features, 2 fixes",
	);
});

test("the install table drops each link whose asset is not attached, with its notes, and the checksums link with SHA256SUMS", () => {
	const table = buildInstallTable({
		version: "0.5.7",
		baseUrl: GH,
		assets: new Set(["PrismaLens-0.5.7-mac-arm64-unsigned.dmg"]),
	});
	assert.equal(
		table,
		[
			"### Install",
			"",
			"| OS | Installer |",
			"|---|---|",
			"| Windows | — |",
			`| macOS | [Apple silicon](${GH}/PrismaLens-0.5.7-mac-arm64-unsigned.dmg) |`,
			"| Linux | — |",
			"",
			`- macOS: ${UNSIGNED_NOTES.darwin}`,
			"",
			"npm (Node 24+): `npm install -g prismalens`",
		].join("\n"),
	);
});

test("links point at the version's GitHub release, or at an explicit base without its trailing slash", () => {
	const body = changelog({ fixes: [bullet("cli", "a")] });
	const table = (options) => {
		const { markdown } = formatReleaseNotes({
			version: "0.5.7",
			body,
			...options,
		});
		return markdown.slice(
			markdown.indexOf("### Install"),
			markdown.indexOf("\n\n### Highlights"),
		);
	};
	assert.deepEqual(
		[table({}), table({ baseUrl: "https://example.test/dl/" })],
		[tableFor(GH), tableFor("https://example.test/dl")],
	);
});

test("v0.5.6's real body renders under 4 KB above the fold with its counts, 8 highlights and the remainder", () => {
	const result = formatReleaseNotes({
		version: "0.5.6",
		body: FIXTURE.body,
	});
	const highlights = [
		"- **frontend:** Another agent picked on the thread page hands the thread off at the next send",
		"- **settings:** Every installed agent is listed with its state; an Off agent's pending resume ends at once",
		"- **threads:** Agents subscribe to a PR's events, delivered once",
		"- **frontend:** Investigation and run views",
		"- **settings:** Sign in, check, turn off and read limits for every agent from Settings → Agents",
		"- **threads:** Fix a failing check or review comment in a new thread, and the panel shows the session and what it started",
		"- **frontend:** PR, checks, diff and panes",
		"- **settings:** Sign in, Off, account and version in Settings → Agents",
	];
	const visible = [
		"**v0.5.6** · 2026-11-21 · 75 features, 128 fixes",
		"",
		tableFor(`${GITHUB_DOWNLOAD_BASE}/v0.5.6`, "0.5.6"),
		"",
		"### Highlights",
		"",
		...highlights,
		"",
		"Plus 212 more changes in the full changelog below.",
	].join("\n");
	assert.equal(visibleOf(result.markdown), visible);
	assert.deepEqual(result.highlights, highlights);
	assert.deepEqual(
		[result.features, result.fixes, result.total],
		[75, 128, 220],
	);
	assert.equal(result.visibleBytes, Buffer.byteLength(visible, "utf8"));
	assert.equal(Buffer.byteLength(visible, "utf8") < 4096, true);
	assert.equal(result.totalBytes, Buffer.byteLength(result.markdown, "utf8"));
});

test("v0.5.6's full release-please changelog sits unaltered inside the details block", () => {
	const { markdown } = formatReleaseNotes({
		version: "0.5.6",
		body: FIXTURE.body,
	});
	assert.equal(
		markdown.slice(markdown.indexOf("<details>")),
		`<details>\n<summary>Full changelog</summary>\n\n${FIXTURE.body.trim()}\n\n</details>\n`,
	);
	assert.equal(extractChangelog(markdown), FIXTURE.body.trim());
});

test("formatting a formatted body again changes nothing", () => {
	const format = (body) =>
		formatReleaseNotes({ version: "0.5.6", body }).markdown;
	const first = format(FIXTURE.body);
	assert.equal(format(first), first);
});

test("refreshing formatted notes without a date keeps the date in their version line when the changelog has no dated heading, and an explicit date still wins", () => {
	const body = "### Bug Fixes\n\n* **cli:** fix a flag\n";
	const first = formatReleaseNotes({
		version: "0.5.6",
		date: "2020-01-02",
		body,
	}).markdown;
	const refreshed = formatReleaseNotes({ version: "0.5.6", body: first });
	const redated = formatReleaseNotes({
		version: "0.5.6",
		date: "2020-03-04",
		body: first,
	});
	assert.deepEqual(
		[refreshed.markdown, redated.markdown.split("\n")[0]],
		[first, "**v0.5.6** · 2020-03-04 · 0 features, 1 fix"],
	);
});

test("formatting an empty body's notes again equals formatting it once: one install table, no changelog", () => {
	const format = (body) =>
		formatReleaseNotes({ version: "0.5.6", date: "2020-01-02", body }).markdown;
	const once = format("");
	assert.deepEqual(
		[
			format(once),
			once.split("### Install").length,
			once.includes("Full changelog"),
		],
		[once, 2, false],
	);
});

test("a formatted body that comes back from GitHub with CRLF line ends keeps one details block and the same counts", () => {
	const first = formatReleaseNotes({ version: "0.5.6", body: FIXTURE.body });
	const again = formatReleaseNotes({
		version: "0.5.6",
		body: first.markdown.replace(/\r?\n/g, "\r\n"),
	});
	assert.equal(again.markdown.split("<details>").length, 2);
	assert.deepEqual(
		[again.features, again.fixes, again.total, visibleOf(again.markdown)],
		[75, 128, 220, visibleOf(first.markdown)],
	);
});

test("at most 8 highlights are listed and the line below them counts the rest", () => {
	const body = changelog({
		features: Array.from({ length: 10 }, (_, i) => bullet("cli", `item ${i}`)),
	});
	const result = formatReleaseNotes({ version: "0.5.7", body });
	assert.deepEqual(
		result.highlights,
		[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `- **cli:** Item ${i}`),
	);
	assert.equal(
		visibleOf(result.markdown).endsWith(
			"- **cli:** Item 7\n\nPlus 2 more changes in the full changelog below.",
		),
		true,
	);
});

test("no remainder line appears when every change is a highlight", () => {
	const body = changelog({ features: [bullet("cli", "only one")] });
	const { markdown } = formatReleaseNotes({ version: "0.5.7", body });
	assert.equal(
		visibleOf(markdown).endsWith("### Highlights\n\n- **cli:** Only one"),
		true,
	);
});

test("a release with changes but no user-facing highlight still counts them below the table", () => {
	const body = changelog({
		fixes: [bullet("ci", "cache"), bullet("db", "index")],
	});
	const result = formatReleaseNotes({ version: "0.5.7", body });
	assert.deepEqual(result.highlights, []);
	assert.match(
		visibleOf(result.markdown),
		/\nPlus 2 more changes in the full changelog below\.$/,
	);
});

test("highlights take only feat and fix entries whose every scope is user-facing or neutral and at least one user-facing", () => {
	const { entries } = parseChangelog(
		changelog({
			features: [
				bullet("ci", "internal scope"),
				bullet("contracts", "another internal scope"),
				bullet(null, "no scope"),
				bullet("#1238", "issue number scope"),
				bullet("api", "unlisted scope"),
				bullet("frontend,ci", "compound with an internal part"),
				bullet("api,frontend", "compound with a user part"),
				bullet("cli, ui", "compound of user parts"),
				bullet("CLI", "upper case scope"),
				bullet("frontend", "address review findings"),
			],
			perf: [bullet("frontend", "a perf entry")],
		}),
	);
	assert.deepEqual(pickHighlights(entries), [
		"- **api,frontend:** Compound with a user part",
		"- **cli, ui:** Compound of user parts",
		"- **CLI:** Upper case scope",
	]);
});

test("highlights list features before fixes, one scope at a time, and stop at the cap", () => {
	const { entries } = parseChangelog(
		changelog({
			features: [
				bullet("cli", "first"),
				bullet("cli", "second"),
				bullet("ui", "third"),
			],
			fixes: [bullet("desktop", "fourth")],
		}),
	);
	assert.deepEqual(
		[pickHighlights(entries), pickHighlights(entries, 2)],
		[
			[
				"- **cli:** First",
				"- **ui:** Third",
				"- **cli:** Second",
				"- **desktop:** Fourth",
			],
			["- **cli:** First", "- **ui:** Third"],
		],
	);
});

test("an entry repeated with other case, punctuation or a PR link, or under both sections, is highlighted once", () => {
	const { entries } = parseChangelog(
		changelog({
			features: [
				bullet("install", "add a shortcut"),
				bullet("install", "Add a shortcut."),
				bullet(
					"install",
					"add a shortcut ([#99](https://example.test/issues/99))",
				),
			],
			fixes: [bullet("install", "add a shortcut")],
		}),
	);
	assert.deepEqual(pickHighlights(entries), ["- **install:** Add a shortcut"]);
});

// release-please writes both an issue link and a PR link on a squash-merged commit (v0.5.6's body).
test("an entry carrying two PR links is the same highlight as the one carrying a single link", () => {
	const one = "([#1181](https://example.test/issues/1181))";
	const two = `${one} ([#1184](https://example.test/issues/1184))`;
	const { entries } = parseChangelog(
		changelog({
			features: [
				bullet("threads", `share reads ${one}`),
				bullet("threads", `share reads ${two}`),
			],
		}),
	);
	assert.deepEqual(pickHighlights(entries), ["- **threads:** Share reads"]);
});

// release-please appends ", closes #n" after the commit link (v0.5.6's body).
test("a highlight drops the commit link and the closes suffix after it", () => {
	const { entries } = parseChangelog(
		changelog({
			features: [
				`${bullet("cli", "add a flag")}, closes [#1101](https://example.test/issues/1101)`,
			],
		}),
	);
	assert.deepEqual(pickHighlights(entries), ["- **cli:** Add a flag"]);
});

/** A directory for one CLI run, removed afterwards. */
function inTemp(run) {
	const dir = mkdtempSync(join(tmpdir(), "pl-rn-"));
	try {
		return run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const cli = (args, options = {}) =>
	spawnSync(process.execPath, [...(options.node ?? []), SCRIPT, ...args], {
		encoding: "utf8",
		input: options.input,
	});

test("the CLI writes --body-file's notes to --out with the given date and only --assets-dir's assets", () => {
	inTemp((dir) => {
		const body = changelog({ fixes: [bullet("cli", "a")] });
		const inFile = join(dir, "in.md");
		const outFile = join(dir, "out.md");
		const assets = join(dir, "assets");
		writeFileSync(inFile, body);
		mkdirSync(assets);
		writeFileSync(join(assets, "SHA256SUMS"), "");
		const run = cli([
			"--version",
			"0.5.7",
			"--date",
			"2027-01-09",
			"--body-file",
			inFile,
			"--out",
			outFile,
			"--assets-dir",
			assets,
		]);
		assert.deepEqual([run.status, run.stdout], [0, ""]);
		assert.equal(
			readFileSync(outFile, "utf8"),
			formatReleaseNotes({
				version: "0.5.7",
				date: "2027-01-09",
				body,
				assets: new Set(["SHA256SUMS"]),
			}).markdown,
		);
	});
});

test("the CLI reads the body from stdin and prints to stdout with links under --base-url", () => {
	const body = changelog({ fixes: [bullet("cli", "a")] });
	const run = cli(
		["--version", "0.5.7", "--base-url", "https://example.test/dl"],
		{ input: body },
	);
	assert.equal(run.status, 0, run.stderr);
	assert.equal(
		run.stdout,
		formatReleaseNotes({
			version: "0.5.7",
			body,
			baseUrl: "https://example.test/dl",
		}).markdown,
	);
});

test("the CLI without --version exits 1 and prints its usage", () => {
	const run = cli([], { input: "" });
	assert.deepEqual(
		[run.status, run.stdout, run.stderr],
		[
			1,
			"",
			"release-notes: usage: release-notes.mjs --version <v> [--body-file <in.md>] [--out <out.md>] [--date <YYYY-MM-DD>] [--base-url <url>] [--assets-dir <dir>]\n",
		],
	);
});
