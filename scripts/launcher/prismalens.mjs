#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { belowNodeFloor, nodeFloorRefusal } from "./node-floor.mjs";

if (belowNodeFloor(process.versions.node)) {
	console.error(nodeFloorRefusal());
	process.exit(1);
}

const { main } = await import("./launcher.mjs");
await main();
