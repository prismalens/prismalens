// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { homeTree } from "@prismalens/config";
import { app, session } from "electron";

const guest = homeTree.browserDesktop();
if (process.env.PL_LAYOUT === "C") {
	const parent = dirname(guest);
	mkdirSync(parent, { recursive: true });
	app.setPath("sessionData", parent);
}
app.once("ready", () => {
	console.log("layout", process.env.PL_LAYOUT, {
		userData: app.getPath("userData"),
		sessionData: app.getPath("sessionData"),
		defaultSession: session.defaultSession.getStoragePath(),
		guest,
	});
});
await import("./browser-isolation.mjs");
