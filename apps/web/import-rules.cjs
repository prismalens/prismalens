// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Which way the UI's imports may go; `pnpm format-and-lint` runs dependency-cruiser with this file.
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const LIBRARY_OUTSIDE_UI = require("./library-outside-ui.cjs");
const VIEW_FOLDERS = require("./view-folders.cjs");

const SRC = "^apps/web/src/";
const C = `${SRC}components/`;
const TESTS =
	"\\.(test|spec)\\.[cm]?[jt]sx?$|^apps/web/src/(test/|test-setup\\.ts$)";

const LIBRARY =
	"(^|node_modules/)(@radix-ui/|radix-ui(/|$)|@ui-sdk/|@base-ui/|@base-ui-components/)";
const IMPORTS_LIBRARY =
	/(from\s+|import\(\s*|require\(\s*)["'](@radix-ui\/|radix-ui["'/]|@ui-sdk\/|@base-ui\/|@base-ui-components\/)/;
// A listed file that stopped importing a library has moved onto a part: its entry must go.
for (const file of LIBRARY_OUTSIDE_UI) {
	const at = join(__dirname, file);
	if (!existsSync(at) || !IMPORTS_LIBRARY.test(readFileSync(at, "utf8")))
		throw new Error(
			`${file} imports no behaviour library: remove it from apps/web/library-outside-ui.cjs`,
		);
}
const escaped = (file) => file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TOAST_STORE = `${SRC}lib/toast\\.ts$`;

const rule = (name, comment, from, to) => ({
	name,
	comment,
	severity: "error",
	from: { ...from, pathNot: [TESTS, from.pathNot ?? []].flat() },
	to,
});

module.exports = {
	forbidden: [
		rule(
			"ui-imports-nothing-above",
			"components/ui is the lowest layer: import from components/ui, lib or hooks. Move a piece ui needs down into one of them.",
			{ path: `${C}ui/` },
			{ path: C, pathNot: `${C}ui/` },
		),
		rule(
			"kit-and-shared-import-no-feature",
			"components/kit, shared and icons may not import a feature folder or routes: import from components/ui, kit or shared. Move a piece they need down into one of them.",
			{ path: `${C}(kit|shared|icons)/` },
			{ path: `${C}|${SRC}routes/`, pathNot: `${C}(ui|icons|kit|shared)/` },
		),
		rule(
			"features-import-no-route",
			"A component may not import routes/: move the shared piece into components/ or lib/.",
			{ path: C },
			{ path: `${SRC}routes/` },
		),
		rule(
			"lib-and-hooks-import-no-component",
			"lib and hooks may not import components/: move the shared piece into lib/ and import it from there in both places.",
			{ path: `${SRC}(lib|hooks)/` },
			{ path: C },
		),
		rule(
			"behaviour-library-only-in-ui",
			"Only components/ui imports @ui-sdk/*, @radix-ui/*, radix-ui or Base UI: import the part from @/components/ui. library-outside-ui.cjs lists the files still to move; it takes no new entry.",
			{
				path: SRC,
				pathNot: [
					`${C}ui/`,
					TOAST_STORE,
					...LIBRARY_OUTSIDE_UI.map((f) => `^apps/web/${escaped(f)}$`),
				],
			},
			{ path: LIBRARY },
		),
		// The one exception: the toast store names the library's queue types. Nothing of it may run here.
		rule(
			"toast-store-takes-library-types-only",
			"lib/toast.ts may only `import type` from the behaviour library; the running part stays in components/ui.",
			{ path: TOAST_STORE },
			{ path: LIBRARY, dependencyTypesNot: ["type-only"] },
		),
		...(VIEW_FOLDERS.length === 0
			? []
			: [
					rule(
						"view-takes-data-as-input",
						"A folder listed in apps/web/view-folders.cjs takes data as input: fetch in a container outside it and pass the data in.",
						{ path: VIEW_FOLDERS.map((f) => `^apps/web/${f}/`) },
						{
							path: `${SRC}lib/api/|${SRC}.*(/|-)store\\.tsx?$|(^|node_modules/)(@tanstack/(react-query|query-core)|@orpc/)`,
						},
					),
				]),
	],
	options: {
		tsPreCompilationDeps: true,
		tsConfig: { fileName: "apps/web/tsconfig.json" },
		doNotFollow: { path: "node_modules" },
		enhancedResolveOptions: {
			exportsFields: ["exports"],
			conditionNames: ["import", "require", "types", "default"],
		},
	},
};
