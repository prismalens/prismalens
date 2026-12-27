// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
//
// Runs one turn on family-agent.mjs, closes the session and prints the turn's text. It never
// calls process.exit: it ends only when the session left nothing that keeps Node running.
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { AcpSession } from "../acp-client.ts";

const TEN_MINUTES = 600_000;
const session = new AcpSession({
	command: process.execPath,
	args: [fileURLToPath(new URL("./family-agent.mjs", import.meta.url))],
	cwd: tmpdir(),
	permission: () => ({ allow: false, why: "no tools", outcome: "denied" }),
	initTimeoutMs: TEN_MINUTES,
	promptTimeoutMs: TEN_MINUTES,
	limits: { wallClockMs: TEN_MINUTES },
});
await session.open();
for await (const item of session.prompt("go"))
	if (item.kind === "update") process.stdout.write(item.update.content.text);
await session.close();
