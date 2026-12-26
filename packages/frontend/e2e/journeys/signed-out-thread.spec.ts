// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { INVESTIGATION_ID } from "./live-stream-fixtures";

test("a signed-out thread visit redirects to device pairing", async ({
	page,
}) => {
	await page.context().clearCookies();
	await page.goto(`/threads/${INVESTIGATION_ID}`);
	await expect(page).toHaveURL("/pair");
});
