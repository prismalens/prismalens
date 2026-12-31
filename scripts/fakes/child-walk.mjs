#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Approve the child start card when "Agents may start threads" is set to Ask.
import { arg, connect, startThread } from "./conditions/lib.mjs";

async function main() {
	const url = (arg("--url") ?? "http://127.0.0.1:3000").replace(/\/$/, "");
	const { api } = await connect(url);
	const id = await startThread(api, "child-walk", "Why do checkouts 502?");
	console.log(
		`Open ${url}/threads/${id} to see the parent start "Check the database pool", message it and show its answer.`,
	);
}

main().catch((e) => {
	console.error(e instanceof Error ? e.message : String(e));
	process.exitCode = 1;
});
