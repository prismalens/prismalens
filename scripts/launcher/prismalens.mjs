#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && minor < 14)) {
	console.error(
		"PrismaLens npm launcher requires Node.js 24.14.0 or later. Download: https://nodejs.org/en/download",
	);
	process.exit(1);
}

const { main } = await import("./launcher.mjs");
await main();
