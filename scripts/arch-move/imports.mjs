// Rewrites import specifiers after plan.mjs --apply. Resolves each one where the file used to
// be (in BASE's tree) and points it at the target's new place. `node scripts/arch-move/imports.mjs [BASE]`
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path/posix";
import { destination } from "./map.mjs";

const BASE = process.argv[2] ?? "862615b8c8d57d8415c2b283af8ce61d3bba67ad";
const git = (...a) =>
	execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const old = new Set(
	git("ls-tree", "-r", "-z", "--name-only", BASE).split("\0").filter(Boolean),
);
const show = (f) => git("show", `${BASE}:${f}`);

const packages = new Map();
for (const f of old) {
	if (!/^packages\/(@prismalens\/)?[^/]+\/package\.json$/.test(f)) continue;
	const json = JSON.parse(show(f));
	packages.set(json.name, {
		dir: path.dirname(f),
		exports: json.exports ?? {},
	});
}

const EXT = [".ts", ".tsx", ".mts", ".cts", ".mjs", ".js", ".json", ".d.mts"];
function resolveOld(base) {
	const stem = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
	for (const c of [
		base,
		...EXT.map((e) => stem + e),
		...EXT.map((e) => base + e),
		...EXT.map((e) => `${base}/index${e}`),
	])
		if (old.has(c)) return c;
	return null;
}

/** The source file an old package specifier read. */
function packageTarget(spec) {
	const name = spec.startsWith("@")
		? spec.split("/").slice(0, 2).join("/")
		: spec.split("/")[0];
	const pkg = packages.get(name);
	if (!pkg) return null;
	const sub = `.${spec.slice(name.length)}`;
	let entry = pkg.exports[sub];
	if (typeof entry === "object")
		entry = entry.import ?? entry.default ?? entry.types;
	if (!entry) return null;
	const file = path.join(pkg.dir, entry);
	for (const c of [
		file.replace("/dist/", "/src/").replace(/\.js$/, ".ts"),
		file.replace("/dist/", "/").replace(/\.js$/, ".ts"),
		file,
		file.replace("/dist/", "/src/"),
	])
		if (old.has(c)) return c;
	return null;
}

const WORKSPACES = [
	["packages/wire/", "@prismalens/wire", "packages/wire/src/"],
	["apps/runtime/", "prismalens", "apps/runtime/src/"],
	["apps/web/", "@prismalens/frontend", "apps/web/src/"],
	["apps/desktop/", "@prismalens/desktop", "apps/desktop/src/"],
	[
		"packages/agent-host/",
		"@prismalens/agent-host",
		"packages/agent-host/src/",
	],
	[
		"packages/agent-adapters/",
		"@prismalens/agent-adapters",
		"packages/agent-adapters/src/",
	],
];
const workspaceOf = (f) => WORKSPACES.find(([dir]) => f.startsWith(dir));

export const exported = new Map(); // specifier -> source file
export const unresolved = [];

function relativeSpec(from, to, style) {
	let target = to;
	if (style === "js")
		target = to
			.replace(/\.(ts|tsx)$/, ".js")
			.replace(/\.mts$/, ".mjs")
			.replace(/\.cts$/, ".cjs");
	else if (style === "none")
		target = to.replace(/\.(ts|tsx)$/, "").replace(/\/index$/, "");
	let rel = path.relative(path.dirname(from), target) || ".";
	if (!rel.startsWith(".")) rel = `./${rel}`;
	return rel;
}

function rewrite(spec, oldFile, newFile) {
	const bare = spec.split("?")[0];
	const query = spec.slice(bare.length);
	if (bare.startsWith(".")) {
		const hit = resolveOld(path.join(path.dirname(oldFile), bare));
		if (!hit) return spec;
		const to = destination(hit);
		if (to === null) {
			unresolved.push(`${newFile}: ${spec} -> dropped ${hit}`);
			return spec;
		}
		const style =
			/\.(js|mjs|cjs)$/.test(bare) && !hit.endsWith(bare.slice(-4))
				? "js"
				: /\.[a-z]+$/i.test(bare) && hit.endsWith(path.extname(bare))
					? "keep"
					: "none";
		const across = workspaceOf(to);
		if (
			across &&
			workspaceOf(newFile) &&
			across !== workspaceOf(newFile) &&
			to.startsWith(across[2])
		)
			return packageSpec(across, to) + query;
		const next = relativeSpec(newFile, to, style);
		return path.join(path.dirname(newFile), next) ===
			path.join(path.dirname(newFile), bare)
			? spec
			: next + query;
	}
	const hit = packageTarget(bare);
	if (!hit) return spec;
	const to = destination(hit);
	if (to === null) {
		unresolved.push(`${newFile}: ${spec} -> dropped ${hit}`);
		return spec;
	}
	const target = workspaceOf(to);
	// Files outside every workspace (tools/, scripts/) import by path.
	if (!target || target === workspaceOf(newFile)) {
		const tsExt =
			!target ||
			newFile.startsWith("packages/wire/src/providers/") ||
			newFile.startsWith("packages/wire/src/registry/");
		return relativeSpec(newFile, to, tsExt ? "keep" : "js") + query;
	}
	return packageSpec(target, to) + query;
}

function packageSpec([dir, name, src], to) {
	const sub = to.startsWith(src)
		? to
				.slice(src.length)
				.replace(/\.(ts|tsx)$/, "")
				.replace(/(^|\/)index$/, "")
		: to.slice(dir.length);
	const next = sub ? `${name}/${sub}` : name;
	exported.set(next, to);
	return next;
}

const SPEC =
	/((?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bvi\.(?:mock|doMock|importActual|unmock)\s*(?:<[^()]*?>)?\(\s*|\bimportOriginal\s*<\s*typeof\s+import\(\s*|\brequire\.resolve\s*\(\s*|\bimport\.meta\.resolve\s*\(\s*)(["']))((?:\.{1,2}\/|@prismalens\/)[^"'\n]*)\2/g;

const only = process.env.ONLY
	? new Set(process.env.ONLY.split("\n").filter(Boolean))
	: null;
let changed = 0;
for (const oldFile of old) {
	if (!/\.(ts|tsx|mts|cts|mjs|js|css)$/.test(oldFile)) continue;
	const newFile = destination(oldFile);
	if (newFile === null || !existsSync(newFile) || (only && !only.has(newFile)))
		continue;
	const before = readFileSync(newFile, "utf8");
	const after = before.replace(
		SPEC,
		(_, head, quote, spec) => head + rewrite(spec, oldFile, newFile) + quote,
	);
	if (after !== before) {
		writeFileSync(newFile, after);
		changed++;
	}
}
console.log(`${changed} files rewritten`);
console.log(
	[...exported]
		.sort()
		.map(([s, f]) => `export ${s} = ${f}`)
		.join("\n"),
);
console.log(unresolved.join("\n"));
