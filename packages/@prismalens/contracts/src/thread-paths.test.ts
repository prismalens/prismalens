// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as mirror from "../../../../scripts/lib/thread-paths.mjs";
import { contract } from "./contracts/index.js";
import { THREAD_RECORDS_PATH, threadPath } from "./thread-paths.js";

it("matches the mounted thread-record contract and script mirror", () => {
	expect(THREAD_RECORDS_PATH).toBe("/investigations");
	expect(threadPath("abc")).toBe("/investigations/abc");
	expect(THREAD_RECORDS_PATH).toBe(contract.investigations.list["~orpc"].route.path);
	expect(THREAD_RECORDS_PATH).toBe(contract.investigations.create["~orpc"].route.path);
	expect(threadPath("abc")).toBe(
		contract.investigations.get["~orpc"].route.path?.replace("{id}", "abc"),
	);
	expect(mirror.THREAD_RECORDS_PATH).toBe(THREAD_RECORDS_PATH);
	expect(mirror.threadPath("abc")).toBe(threadPath("abc"));
});
