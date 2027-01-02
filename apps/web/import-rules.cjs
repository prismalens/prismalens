// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Which way the UI's imports may go; `pnpm format-and-lint` runs dependency-cruiser with this file.
const VIEW_FOLDERS = require("./view-folders.cjs");

const SRC = "^apps/web/src/";
const C = `${SRC}components/`;
const TESTS =
	"\\.(test|spec)\\.[cm]?[jt]sx?$|^apps/web/src/(test/|test-setup\\.ts$)";

const LIBRARY = "(^|node_modules/)(@radix-ui/|radix-ui(/|$)|@ui-sdk/)";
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
			"components/ui is the lowest layer: import from components/ui, components/icons, lib or hooks. Move a piece ui needs down into one of them.",
			{ path: `${C}ui/` },
			{ path: C, pathNot: `${C}(ui|icons)/` },
		),
		rule(
			"kit-and-shared-import-no-feature",
			"components/kit and components/shared may not import a feature folder or routes: import from components/ui, kit or shared. Move a piece they need down into one of them.",
			{ path: `${C}(kit|shared)/` },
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
			"behaviour-library-only-in-ui-and-kit",
			"Only components/ui and components/kit import @radix-ui/*, radix-ui or @ui-sdk/*: import the part from @/components/ui or @/components/kit.",
			{ path: SRC, pathNot: `${C}(ui|kit)/|${TOAST_STORE}` },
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
							path: `${SRC}lib/api/|${SRC}lib/([^/]*-)?store\\.|(^|node_modules/)(@tanstack/(react-query|query-core)|@orpc/)`,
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
