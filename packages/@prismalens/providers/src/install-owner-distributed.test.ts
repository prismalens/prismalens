// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
import { describe, expect, it } from "vitest";
import { installOwner } from "./kinds/install-owner.ts";
import * as owners from "./install-owners.install-owner.ts";

const distributed = () => {
 const found = installOwner.guards.find((g) => g.name === "distributed");
 if (!found) throw new Error("installOwner kind has no distributed guard");
 return found;
};
const check = (rows: Record<string, unknown>[]) => distributed().check({
 kind: "installOwner", manifest: {} as never, entries: [] as never,
 live: (() => new Map(rows.map((row) => [row.id, row]))) as never,
});

describe("distributed install owner guard", () => {
 it("reports each invalid declaration and accepts valid declarations", () => {
  expect(check([
   { id: "absent" }, { id: "missing", distributed: true },
   { id: "unexpected", distributed: false, admission: { os: ["linux"] } },
   { id: "yes", distributed: true, admission: { os: ["linux"] } },
   { id: "no", distributed: false },
  ])).toEqual(["absent has no distributed field", "missing is distributed but declares no admission", "unexpected is not distributed but declares admission"]);
 });
 it("accepts the real registry", () => {
  expect(check(Object.values(owners))).toEqual([]);
 });
});
