#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Formats a release-please GitHub release body so downloads stay above the fold:
// one version line, an OS install table, at most 8 user-facing highlights, and the
// full changelog collapsed inside <details> (#1238).
//   node scripts/release-notes.mjs --version <v> [--body-file <in.md>] [--out <out.md>]
//     [--date <YYYY-MM-DD>] [--mirrored | --check-mirror | --base-url <url>] [--assets-dir <dir>]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const GITHUB_DOWNLOAD_BASE =
	"https://github.com/prismalens/prismalens/releases/download";
export const MIRROR_DOWNLOAD_BASE = "https://downloads.prismalens.io";
export const MAX_HIGHLIGHTS = 8;

const USER_FACING_SCOPES = new Set([
	"alerts",
	"browser",
	"cli",
	"composer",
	"desktop",
	"frontend",
	"home",
	"inbox",
	"incidents",
	"install",
	"picker",
	"projects",
	"runs",
	"schedules",
	"services",
	"settings",
	"shell",
	"thread",
	"threads",
	"ui",
]);

const INTERNAL_SCOPES = new Set([
	"agent-host",
	"agents",
	"ci",
	"contracts",
	"database",
	"db",
	"deps",
	"e2e",
	"fakes",
	"lint",
	"nightly",
	"registry",
	"release",
	"scripts",
	"sim",
	"standalone",
	"test",
	"tests",
]);

const INTERNAL_NOISE =
	/\b(coderabbit|review debt|review findings|sol implementation|re-baseline|stale ceilings|ui:budget|design kit, ui, shared|lib clients, hooks|lib helpers|registry kernel)\b/i;

/** The date on the version line of notes this script already formatted, else null. */
function generatedDate(body) {
	const header = /^\s*\*\*v[^*\s]+\*\* · (\d{4}-\d{2}-\d{2})\b/.exec(body);
	return header ? header[1] : null;
}

/** The raw changelog: the <details> block's inside; formatted notes without one have none. */
export function extractChangelog(body) {
	const wrapped =
		/<details>\s*<summary>Full changelog<\/summary>\s*([\s\S]*?)\s*<\/details>\s*$/i.exec(
			body,
		);
	if (wrapped) return wrapped[1].trim();
	return generatedDate(body) ? "" : body.trim();
}

function cleanDescription(raw) {
	let s = raw.replace(/\s+/g, " ").trim();
	let prev;
	do {
		prev = s;
		s = s
			.replace(/(?:,\s*closes\s+(?:\[#\d+\]\([^)]+\)|#\d+))+\s*$/i, "")
			.replace(/\s*\(\[(?:#\d+|[0-9a-f]{7,40})\]\([^)]+\)\)\s*$/i, "")
			.trim();
	} while (s !== prev);
	return s.replace(/\[(#\d+)\]\([^)]+\)/g, "$1").trim();
}

function capitalize(text) {
	if (!text) return text;
	return text[0].toUpperCase() + text.slice(1);
}

/** Parses release-please markdown into date, counts, and structured entries. */
export function parseChangelog(changelog) {
	const dateMatch = /^##\s+.*?\((\d{4}-\d{2}-\d{2})\)/m.exec(changelog);
	const date = dateMatch ? dateMatch[1] : null;
	let section = "";
	let features = 0;
	let fixes = 0;
	let total = 0;
	const entries = [];

	for (const line of changelog.split(/\r?\n/)) {
		if (line.startsWith("### ")) {
			section = line.slice(4).trim();
			continue;
		}
		if (!line.startsWith("* ")) continue;
		total++;
		const kind =
			section === "Features"
				? "feat"
				: section === "Bug Fixes"
					? "fix"
					: "other";
		if (kind === "feat") features++;
		else if (kind === "fix") fixes++;

		const scoped = /^\*\s+\*\*([^:*]+):\*\*\s+(.+)$/.exec(line);
		const scope = scoped ? scoped[1].trim() : null;
		const description = cleanDescription(scoped ? scoped[2] : line.slice(2));
		entries.push({ kind, scope, description });
	}

	return { date, features, fixes, total, entries };
}

function isUserFacingScope(scope) {
	if (!scope) return false;
	const parts = scope
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
	return (
		parts.some((p) => USER_FACING_SCOPES.has(p)) &&
		!parts.some((p) => INTERNAL_SCOPES.has(p))
	);
}

/** Selects up to `max` unique user-facing highlights, features first and balanced across scopes. */
export function pickHighlights(entries, max = MAX_HIGHLIGHTS) {
	const candidates = [];
	const seen = new Set();
	for (const entry of entries) {
		if (entry.kind !== "feat" && entry.kind !== "fix") continue;
		if (!isUserFacingScope(entry.scope)) continue;
		if (!entry.description || INTERNAL_NOISE.test(entry.description)) continue;
		const key = entry.description.toLowerCase().replace(/[.!?]+$/, "");
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push(entry);
	}

	const picked = [];
	const pickBucket = (kind) => {
		const bucket = candidates.filter((c) => c.kind === kind);
		const used = new Set();
		const byScope = new Map();
		for (const item of bucket) {
			const s = item.scope.toLowerCase();
			if (!byScope.has(s)) byScope.set(s, []);
			byScope.get(s).push(item);
		}
		while (picked.length < max) {
			let added = false;
			for (const list of byScope.values()) {
				const next = list.find((item) => !used.has(item));
				if (next) {
					used.add(next);
					picked.push(next);
					added = true;
					if (picked.length >= max) break;
				}
			}
			if (!added) break;
		}
	};

	pickBucket("feat");
	if (picked.length < max) pickBucket("fix");

	return picked.map((h) => `- **${h.scope}:** ${capitalize(h.description)}`);
}

function linkOrDash(base, asset, assets, label) {
	if (assets && !assets.has(asset)) return "—";
	return `[${label}](${base}/${asset})`;
}

/** Builds the per-OS Install table linking CLI archives, desktop zips, and install commands. */
export function buildInstallTable({ version, baseUrl, assets = null }) {
	const link = (asset, label) => linkOrDash(baseUrl, asset, assets, label);
	const macCli = [
		link(`prismalens-${version}-darwin-arm64.tar.gz`, "arm64"),
		link(`prismalens-${version}-darwin-x64.tar.gz`, "x64"),
	]
		.filter((s) => s !== "—")
		.join(" · ");
	const linuxCli = [
		link(`prismalens-${version}-linux-x64.tar.gz`, "x64"),
		link(`prismalens-${version}-linux-arm64.tar.gz`, "arm64"),
	]
		.filter((s) => s !== "—")
		.join(" · ");
	const winCli = link(`prismalens-${version}-win32-x64.zip`, "x64");
	const macApp = link("PrismaLens-macOS-ARM64-unsigned.zip", "arm64 zip");
	const linuxApp = link("PrismaLens-Linux-X64-unsigned.zip", "x64 zip");
	const winApp = link("PrismaLens-Windows-X64-unsigned.zip", "x64 zip");
	const sums = link("SHA256SUMS", "SHA256SUMS");

	const lines = [
		"### Install",
		"",
		"| OS | CLI | Desktop app (unsigned preview) | Install command |",
		"|---|---|---|---|",
		`| macOS | ${macCli || "—"} | ${macApp} | \`curl -fsSL https://prismalens.io/install.sh \\| sh\` |`,
		`| Linux | ${linuxCli || "—"} | ${linuxApp} | \`curl -fsSL https://prismalens.io/install.sh \\| sh\` |`,
		`| Windows | ${winCli} | ${winApp} | \`irm https://prismalens.io/install.ps1 \\| iex\` |`,
		"",
		`npm (Node 24+): \`npm install -g prismalens\`${sums === "—" ? "" : ` · Checksums: ${sums}`}`,
	];
	return lines.join("\n");
}

/** Renders the complete release body and returns size metrics for above-the-fold verification. */
export function formatReleaseNotes({
	version,
	date,
	body,
	mirrored = false,
	baseUrl,
	assets = null,
	maxHighlights = MAX_HIGHLIGHTS,
}) {
	const cleanVersion = version.replace(/^v/, "");
	const changelog = extractChangelog(body);
	const parsed = parseChangelog(changelog);
	const resolvedDate =
		date ||
		generatedDate(body) ||
		parsed.date ||
		new Date().toISOString().slice(0, 10);
	const resolvedBase = (
		baseUrl ||
		`${mirrored ? MIRROR_DOWNLOAD_BASE : GITHUB_DOWNLOAD_BASE}/v${cleanVersion}`
	).replace(/\/+$/, "");

	const counts =
		parsed.features || parsed.fixes
			? ` · ${parsed.features} ${parsed.features === 1 ? "feature" : "features"}, ${parsed.fixes} ${parsed.fixes === 1 ? "fix" : "fixes"}`
			: "";
	const header = `**v${cleanVersion}** · ${resolvedDate}${counts}`;
	const install = buildInstallTable({
		version: cleanVersion,
		baseUrl: resolvedBase,
		assets,
	});
	const highlights = pickHighlights(parsed.entries, maxHighlights);

	const visibleParts = [header, "", install];
	if (highlights.length > 0) {
		visibleParts.push("", "### Highlights", "", ...highlights);
	}
	const remaining = parsed.total - highlights.length;
	if (remaining > 0) {
		visibleParts.push(
			"",
			`Plus ${remaining} more ${remaining === 1 ? "change" : "changes"} in the full changelog below.`,
		);
	}

	const visible = visibleParts.join("\n");
	const details = changelog
		? `\n\n<details>\n<summary>Full changelog</summary>\n\n${changelog}\n\n</details>`
		: "";
	const markdown = `${visible}${details}\n`;

	return {
		markdown,
		visibleBytes: Buffer.byteLength(visible, "utf8"),
		totalBytes: Buffer.byteLength(markdown, "utf8"),
		features: parsed.features,
		fixes: parsed.fixes,
		total: parsed.total,
		highlights,
	};
}

export async function isMirrored(version, fetchImpl = fetch) {
	const cleanVersion = version.replace(/^v/, "");
	try {
		const res = await fetchImpl(
			`${MIRROR_DOWNLOAD_BASE}/v${cleanVersion}/SHA256SUMS`,
			{ method: "HEAD", signal: AbortSignal.timeout(10_000) },
		);
		return res.ok;
	} catch {
		return false;
	}
}

async function main() {
	const { values } = parseArgs({
		options: {
			version: { type: "string" },
			date: { type: "string" },
			"body-file": { type: "string" },
			out: { type: "string" },
			"base-url": { type: "string" },
			mirrored: { type: "boolean", default: false },
			"check-mirror": { type: "boolean", default: false },
			"assets-dir": { type: "string" },
		},
	});
	if (!values.version) {
		throw new Error(
			"usage: release-notes.mjs --version <v> [--body-file <in.md>] [--out <out.md>] [--date <YYYY-MM-DD>] [--mirrored | --check-mirror | --base-url <url>] [--assets-dir <dir>]",
		);
	}
	const body = values["body-file"]
		? readFileSync(values["body-file"], "utf8")
		: readFileSync(0, "utf8");
	const mirrored =
		values.mirrored ||
		(values["check-mirror"] ? await isMirrored(values.version) : false);
	const assets = values["assets-dir"]
		? new Set(readdirSync(values["assets-dir"]))
		: null;
	const result = formatReleaseNotes({
		version: values.version,
		date: values.date,
		body,
		mirrored,
		baseUrl: values["base-url"],
		assets,
	});
	if (values.out) {
		writeFileSync(values.out, result.markdown, "utf8");
	} else {
		process.stdout.write(result.markdown);
	}
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main().catch((err) => {
		console.error(`release-notes: ${err.message}`);
		process.exit(1);
	});
}
