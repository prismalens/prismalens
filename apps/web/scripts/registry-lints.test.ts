// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * L10, L11 and L12 fire on the spellings they name and stay quiet on the
 * exclusions (#1335). Fixtures live under src/ so biome.json's plugin scopes
 * apply, and they are removed before the test returns.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const src = join(repoRoot, "apps/web/src");
const fixtureDir = join(src, "lint-fixture-kit1");
const kitFile = join(src, "components/kit/lint-fixture-kit1.tsx");

const L10_IMPORT =
	"[L10] A composite built by hand. Fix: pnpm registry ls behaviour, then use the kit's; a new pattern is a new behaviour entry.";
const L10_ROLE =
	"[L10] A composite role written by hand. Fix: pnpm registry ls behaviour, then use the kit's; a new pattern is a new behaviour entry.";
const L10_ACTIVE =
	"[L10] aria-activedescendant written by hand. Fix: the kit PickerList owns virtual focus; pnpm registry brief picker.";
const L10_TAB =
	"[L10] A roving tabIndex by hand. Fix: pnpm registry ls behaviour, then use the kit's tabs, rail or menu.";
const L11_ARROW =
	"[L11] Arrow or Home/End keys handled outside the kit. Fix: use the kit composite (pnpm registry ls behaviour) or add an edge in kit/edges.ts.";
const L12_MUTATE =
	"[L12] A write started in a JSX handler. Fix: declare it as an action (target, run returning the Promise) and use <ActionButton>, useActionForm or runAction, so one per target is admitted and every control shows it pending.";

const FIRE = `import { Command } from "cmdk";
import { Command as SdkCommand } from "@ui-sdk/react/command";
import { Listbox } from "@ui-sdk/react/listbox";
import { Command as UICommand } from "@/components/ui/command";
import { Tabs } from "radix-ui";

const on = true;
const active = { "aria-activedescendant": "row-1" };
const m = {
	mutate(_body: object) {
		return undefined;
	},
	mutateAsync(_body: object) {
		return Promise.resolve(undefined);
	},
};

export function Fire() {
	return (
		<form onSubmit={() => m.mutateAsync({})}>
			<div role="listbox" aria-activedescendant="row-1" tabIndex={on ? 0 : -1}>
				<button
					type="button"
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") e.preventDefault();
					}}
				>
					down
				</button>
				<button type="button" onClick={() => m.mutate({})}>
					save
				</button>
				<button type="submit">go</button>
			</div>
			{Command}
			{UICommand}
			{SdkCommand}
			{Listbox}
			{Tabs}
			{active["aria-activedescendant"]}
		</form>
	);
}
`;

const QUIET = `import type { Command } from "cmdk";

type Mut = { mutate: (body: object) => void };

export function Quiet(m: Mut, _cmd: Command | null) {
	function save() {
		m.mutate({});
	}
	return (
		<div>
			<span role="img" aria-label="star" />
			<div role="dialog" aria-label="note" />
			<div role="status">Saved</div>
			<button type="button" onClick={save}>
				save
			</button>
		</div>
	);
}
`;

const QUERY = `export function query() {
	return getByRole("listbox");
}

declare function getByRole(role: string): string;
`;

const KIT = `export function KitHand() {
	return (
		<div
			role="listbox"
			onKeyDown={(e) => {
				if (e.key === "ArrowDown") e.preventDefault();
			}}
		/>
	);
}
`;

function writeFixtures() {
	mkdirSync(fixtureDir, { recursive: true });
	writeFileSync(join(fixtureDir, "fire.tsx"), FIRE, "utf8");
	writeFileSync(join(fixtureDir, "quiet.tsx"), QUIET, "utf8");
	writeFileSync(join(fixtureDir, "query.test.tsx"), QUERY, "utf8");
	writeFileSync(kitFile, KIT, "utf8");
}

function removeFixtures() {
	rmSync(fixtureDir, { recursive: true, force: true });
	rmSync(kitFile, { force: true });
}

/** `[L10]` / `[L11]` / `[L12]` lines, grouped by the file header above them. */
function messagesByFile(output: string): Map<string, string[]> {
	const grouped = new Map<string, string[]>();
	let current = "";
	for (const raw of output.split(/\r?\n/)) {
		const line = raw.trim();
		const header = /^(.*\.(?:tsx|ts)):\d+:\d+\s/.exec(line);
		if (header?.[1]) {
			current = header[1].replaceAll("\\", "/");
			if (!grouped.has(current)) grouped.set(current, []);
			continue;
		}
		const message = line.replace(/^[×!]\s*/, "");
		if (
			current &&
			(message.startsWith("[L10]") ||
				message.startsWith("[L11]") ||
				message.startsWith("[L12]") ||
				message.startsWith("[L13]"))
		) {
			grouped.get(current)?.push(message);
		}
	}
	return grouped;
}

function linesFor(grouped: Map<string, string[]>, suffix: string): string[] {
	const hit = [...grouped.entries()].find(([file]) => file.endsWith(suffix));
	return hit?.[1] ?? [];
}

function counts(lines: string[]): Record<string, number> {
	const tally: Record<string, number> = {};
	for (const line of lines) tally[line] = (tally[line] ?? 0) + 1;
	return tally;
}

// Each case starts Biome through pnpm, which takes over a minute on a loaded machine.
const LINT_MS = 300_000;

describe("L10, L11 and L12", () => {
	afterAll(removeFixtures);

	it(
		"counts each [L10], [L11] and [L12] line on the spellings that must fire, and none on img, dialog, status, a test getByRole(\"listbox\"), a kit file, a named mutate handler or import type from cmdk",
		{ timeout: LINT_MS },
		() => {
			removeFixtures();
			writeFixtures();
			const result = spawnSync(
				"pnpm",
				[
					"exec",
					"biome",
					"lint",
					"--max-diagnostics=100",
					"apps/web/src/lint-fixture-kit1/fire.tsx",
					"apps/web/src/lint-fixture-kit1/quiet.tsx",
					"apps/web/src/lint-fixture-kit1/query.test.tsx",
					"apps/web/src/components/kit/lint-fixture-kit1.tsx",
				],
				{ cwd: repoRoot, encoding: "utf8", shell: true },
			);
			const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
			const grouped = messagesByFile(output);
			expect(counts(linesFor(grouped, "lint-fixture-kit1/fire.tsx"))).toEqual({
				[L10_IMPORT]: 5,
				[L10_ROLE]: 1,
				[L10_ACTIVE]: 2,
				[L10_TAB]: 1,
				[L11_ARROW]: 1,
				[L12_MUTATE]: 2,
			});
			expect(linesFor(grouped, "lint-fixture-kit1/quiet.tsx")).toEqual([]);
			expect(linesFor(grouped, "lint-fixture-kit1/query.test.tsx")).toEqual(
				[],
			);
			expect(
				linesFor(grouped, "components/kit/lint-fixture-kit1.tsx"),
			).toEqual([]);
			removeFixtures();
		},
	);
});

const L13 = "[L13] A read hook's data taken without its state. Fix: wrap the query in useRead (lib/api/read.ts) and render through <Read>, so loading and failed never show as empty; a real fallback carries a biome-ignore with its reason.";

describe("L13 read data", () => {
	afterAll(removeFixtures);
	it("reports hook data destructuring and nullish data fallbacks, but excludes documented fallbacks, non-hooks, API files and tests", { timeout: LINT_MS }, () => {
		removeFixtures();
		mkdirSync(fixtureDir, { recursive: true });
		const apiFile = join(src, "lib/api/lint-fixture-l13.ts");
		const fire = `const { data } = useThing();
const { data: x, isPending } = useOther(1);
const { nested: { data: y } } = useNested();
const a = q.data ?? [];
const b = data ?? [];
`;
		const quiet = `const { isPending } = useThing();
const a = other?.x ?? 0;
const { data } = notAHook();
// biome-ignore lint/plugin/l13-read-data: deliberate fallback
const b = q.data ?? [];
`;
		writeFileSync(join(fixtureDir, "l13-fire.ts"), fire);
		writeFileSync(join(fixtureDir, "l13-quiet.ts"), quiet);
		writeFileSync(join(fixtureDir, "l13.test.ts"), fire);
		writeFileSync(apiFile, fire);
		try {
			const result = spawnSync("pnpm", ["exec", "biome", "lint", "--max-diagnostics=100", "apps/web/src/lint-fixture-kit1/l13-fire.ts", "apps/web/src/lint-fixture-kit1/l13-quiet.ts", "apps/web/src/lint-fixture-kit1/l13.test.ts", "apps/web/src/lib/api/lint-fixture-l13.ts"], { cwd: repoRoot, encoding: "utf8", shell: true });
			const grouped = messagesByFile(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
			expect(counts(linesFor(grouped, "l13-fire.ts"))).toEqual({ [L13]: 5 });
			expect(linesFor(grouped, "l13-quiet.ts")).toEqual([]);
			expect(linesFor(grouped, "l13.test.ts")).toEqual([]);
			expect(linesFor(grouped, "lib/api/lint-fixture-l13.ts")).toEqual([]);
		} finally {
			rmSync(apiFile, { force: true });
			removeFixtures();
		}
	});
});

describe("one-confirm", () => {
	afterAll(removeFixtures);
	it("reports an import of the alert dialog and of its inner file, and stays quiet on the plain dialog and in shared/Confirm", { timeout: LINT_MS }, () => {
		removeFixtures();
		mkdirSync(fixtureDir, { recursive: true });
		const fire = (module: string) => `export { AlertDialog } from "@/components/ui/${module}";\n`;
		const files = { "outer.ts": "alert-dialog", "inner.ts": "alert-dialog-impl", "plain.ts": "dialog" };
		for (const [file, module] of Object.entries(files))
			writeFileSync(join(fixtureDir, file), fire(module));
		const lint = (path: string) => {
			const result = spawnSync("pnpm", ["exec", "biome", "lint", "--max-diagnostics=100", path], { cwd: repoRoot, encoding: "utf8", shell: true });
			const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
			return {
				checked: /Checked 1 file/.test(output),
				confirm: output.split("A confirm is shared/Confirm;").length - 1,
			};
		};
		const at = "apps/web/src/lint-fixture-kit1";
		expect({
			outer: lint(`${at}/outer.ts`),
			inner: lint(`${at}/inner.ts`),
			plain: lint(`${at}/plain.ts`),
			wrapper: lint("apps/web/src/components/shared/Confirm.tsx"),
		}).toEqual({
			outer: { checked: true, confirm: 1 },
			inner: { checked: true, confirm: 1 },
			plain: { checked: true, confirm: 0 },
			wrapper: { checked: true, confirm: 0 },
		});
		removeFixtures();
	});
});
