// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE = resolve(import.meta.dirname, "../..");
const { dev } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")).scripts as { dev: string };

/** The port the command `pnpm dev` wraps would see, with `shell` set in the shell that ran it. */
function port(shell: Record<string, string>): string {
	const { PRISMALENS_PORT: _, ...env } = process.env;
	const wrapper = dev.slice(0, dev.indexOf(" -- ") + 4);
	return execSync(`${wrapper}node -p process.env.PRISMALENS_PORT`, {
		cwd: PACKAGE,
		encoding: "utf8",
		env: { ...env, ...shell, PATH: `${join(PACKAGE, "node_modules/.bin")}${delimiter}${process.env.PATH}` },
		windowsHide: true,
	}).trim();
}

// The package also depends on `dotenv`, whose own `dotenv` command takes none of dotenv-cli's flags.
describe("the defaults `pnpm dev` loads", { timeout: 20_000 }, () => {
	it("gives the server port 3001", () => {
		expect(port({})).toBe("3001");
	});

	it("keeps a port already set in the shell", () => {
		expect(port({ PRISMALENS_PORT: "3640" })).toBe("3640");
	});
});
