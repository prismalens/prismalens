// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { sourcesContract } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { OpenAPIController } from "./openapi.controller.js";

describe("OpenAPIController and contracts dead routes (#1066)", () => {
	it("OpenAPIController has no docs handler and is not public", () => {
		expect(OpenAPIController.http.open).toBeUndefined();

		const proto = OpenAPIController.prototype as unknown as Record<
			string,
			unknown
		>;
		expect(proto.docs).toBeUndefined();
		expect(proto.getScalarDocs).toBeUndefined();
	});

	it("sourcesContract has no retest", () => {
		expect("retest" in sourcesContract).toBe(false);
	});
});
