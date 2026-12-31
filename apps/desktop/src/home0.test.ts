// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveDesktopHome } from "./home.js";

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-desktop-"));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("HOME0: desktop resolveDesktopHome refusals (§3)", () => {
	it("returns { refused } rather than throwing on R1 (PRISMALENS_WORKSPACE_DIR)", () => {
		const oldWs = join(scratch, "old-ws");
		const res = resolveDesktopHome(
			{
				PRISMALENS_WORKSPACE_DIR: oldWs,
				PRISMALENS_INSTALL_DIR: join(scratch, "install"),
			},
			process.platform,
			true,
		);
		expect(res).toEqual({
			legacy: null,
			refused: `PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${oldWs}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`,
		});
	});

	it("returns { refused } rather than throwing on R2 (relative PRISMALENS_HOME)", () => {
		const res = resolveDesktopHome(
			{
				PRISMALENS_HOME: "rel/desktop-home",
				PRISMALENS_INSTALL_DIR: join(scratch, "install"),
			},
			process.platform,
			true,
		);
		expect(res).toEqual({
			legacy: null,
			refused: 'PRISMALENS_HOME must be an absolute path, got "rel/desktop-home"',
		});
	});

	it.each([
		{
			name: "H equals I",
			homeRel: "same",
			installRel: "same",
		},
		{
			name: "H inside I",
			homeRel: join("inst", "sub"),
			installRel: "inst",
		},
		{
			name: "I inside H",
			homeRel: "home",
			installRel: join("home", "inst"),
		},
	])(
		"returns { refused } rather than throwing on R3 ($name)",
		({ homeRel, installRel }) => {
			const base = mkdtempSync(join(scratch, "overlap-"));
			const home = join(base, homeRel);
			const install = join(base, installRel);
			const res = resolveDesktopHome(
				{
					PRISMALENS_HOME: home,
					PRISMALENS_INSTALL_DIR: install,
				},
				process.platform,
				true,
			);
			expect(res).toEqual({
				legacy: null,
				refused: `The home (${home}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
			});
		},
	);
});
