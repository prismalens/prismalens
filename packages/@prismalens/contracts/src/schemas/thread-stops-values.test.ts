// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { agentSignedOut } from "./thread-stops-values.js";

describe("agentSignedOut: an agent exit on its own sign-in (#1334 L3-05)", () => {
	it.each([
		"harness exited early (code=1 signal=null): Not logged in. Run claude /login",
		"harness exited early (code=1 signal=null): You are not signed in. Please sign in first.",
		"harness exited early (code=1 signal=null): Error: authentication required",
		"harness exited early (code=1 signal=null): OAuth token has expired. Please log in again.",
		"harness exited early (code=1 signal=null): Failed to authenticate with the provider",
	])("is true for %s", (error) => {
		expect(agentSignedOut(error)).toBe(true);
	});

	it.each([
		"harness exited early (code=1 signal=null): GET https://api.example.com/login returned 403",
		"harness exited early (code=1 signal=null): loading plugin oauth-helper failed: ENOENT",
		"harness exited early (code=1 signal=null): fetch /oauth/authorize timed out",
		"harness exited early (code=137 signal=SIGKILL)",
		"harness exited early (code=1 signal=null): wrote signed in-flight request log",
	])("is false for %s", (error) => {
		expect(agentSignedOut(error)).toBe(false);
	});
});
