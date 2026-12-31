// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test as setup } from "@playwright/test";
import { simClientEnv } from "../../../../scripts/sim/lib.mjs";
import { keyOfPage, sendKey } from "../device-key";
import { setFirstRunDone } from "../steps/product";
import { readSim } from "./bar";

const SIM_DIR = resolve(process.env.BAR_SIM_DIR ?? "../../.sim-checks");
const OUT = resolve(process.env.BAR_OUT ?? "test-results/bar");

/** Pairs as the host's browser does: an operator link minted on the sim's workspace. */
setup("pair the bar checks' browser with the sim", async ({ browser }) => {
	setup.setTimeout(120_000);
	const sim = readSim(SIM_DIR);
	const state = JSON.parse(readFileSync(join(SIM_DIR, "state.json"), "utf8"));
	const context = await browser.newContext({ baseURL: sim.url });
	const page = await context.newPage();
	const out = execSync(
		"pnpm --silent --filter prismalens cli pair --operator",
		{
			windowsHide: true,
			encoding: "utf8",
			cwd: resolve(import.meta.dirname, "../../../.."),
			env: { ...process.env, ...simClientEnv(state.workspace) },
		},
	);
	const token = out.match(/\/pair#([^\s#]+)/)?.[1];
	expect(token, `no pairing link in:\n${out}`).toBeTruthy();
	await page.goto(`/pair#${token}`);
	await page.waitForURL(/\/(new|threads|welcome)/);
	sendKey(page.request, await keyOfPage(page));
	// The checks start past first run's one-time screen (#1239).
	await setFirstRunDone(page, true, sim.url);
	mkdirSync(OUT, { recursive: true });
	await context.storageState({ path: join(OUT, "paired-state.json") });
	await context.close();
});
