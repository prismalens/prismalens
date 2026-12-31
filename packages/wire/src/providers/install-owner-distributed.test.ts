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
   { id: "yes", distributed: true, admission: { os: ["linux"], artifacts: ["cli-linux-x64"] } },
   { id: "no", distributed: false },
  ])).toEqual(["absent has no distributed field", "missing is distributed but declares no admission", "unexpected is not distributed but declares admission"]);
 });
 it("accepts the real registry", async () => {
  expect(await Promise.all(Object.values(owners).map((owner) => installOwner.schema["~standard"].validate(owner)))).toEqual(Object.values(owners).map(() => expect.objectContaining({ value: expect.anything() })));
  expect(check(Object.values(owners))).toEqual([]);
 });
 it("rejects an owner with no admitted operating systems", async () => {
  expect(await installOwner.schema["~standard"].validate({ kind: "installOwner", id: "invalid", label: "Invalid", distributed: true, admission: { os: [] } })).toEqual(expect.objectContaining({ issues: expect.arrayContaining([expect.objectContaining({ message: expect.any(String) })]) }));
 });
});

it("rejects undefined and empty admission while accepting artifact-only, job-only and development owners", () => {
 expect(check([
  { id: "undef", distributed: true, admission: undefined },
  { id: "bare", distributed: true, admission: { os: ["linux"] } },
  { id: "empty", distributed: true, admission: { os: ["linux"], artifacts: [], jobs: [] } },
  { id: "artifact", distributed: true, admission: { os: ["linux"], artifacts: ["cli-linux-x64"] } },
  { id: "job", distributed: true, admission: { os: ["linux"], jobs: ["npm"] } },
  { id: "dev", distributed: false },
 ])).toEqual(["undef is distributed but declares no admission", "bare declares admission with no artifacts or jobs", "empty declares admission with no artifacts or jobs"]);
});
