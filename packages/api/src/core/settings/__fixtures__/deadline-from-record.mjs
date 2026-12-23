// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Preload: holds this process's clock still until RECORD exists, so no deadline passes before the new version has the database. */
import { existsSync } from "node:fs";

const realNow = Date.now;
const start = realNow();
let recorded = false;
Date.now = () => {
	recorded ||= existsSync(process.env.RECORD);
	return recorded ? realNow() : start;
};
