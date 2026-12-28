// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { homeFile, UPDATE_PATHS } from "./home-tree.js";

it("exports all update paths relative to the home", () => {
 expect(UPDATE_PATHS).toEqual({
  channel: join("config", "channel.json"),
  check: join("cache", "update", "check.json"),
  checkNightlyPackage: join("cache", "update", "check-nightly-package.json"),
  releaseNotes: join("cache", "update", "release-notes.json"),
  handoff: join("state", "update", "handoff.json"),
  result: join("state", "update", "result.json"),
  outcome: join("state", "update", "outcome.json"),
  trial: join("state", "update", "trial"),
  ran: join("state", "update", "ran.json"),
 });
});

it("opens a fresh home and creates the update file's parent", () => {
 const root = mkdtempSync(join(tmpdir(), "pl-update-paths-"));
 const home = join(root, "new-home");
 try {
  expect(homeFile(home, UPDATE_PATHS.result)).toBe(join(home, "state", "update", "result.json"));
  expect(existsSync(join(home, "home.json"))).toBe(true);
  expect(existsSync(join(home, "state", "update"))).toBe(true);
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it("refuses a nonempty foreign home without creating a marker or update folder", () => {
 const home = mkdtempSync(join(tmpdir(), "pl-foreign-home-"));
 try {
  writeFileSync(join(home, "other.txt"), "keep");
  expect(() => homeFile(home, UPDATE_PATHS.result)).toThrow(`${home} isn't empty and isn't a PrismaLens home; choose a new or empty folder. Nothing was changed.`);
  expect(existsSync(join(home, "home.json"))).toBe(false);
  expect(existsSync(join(home, "state"))).toBe(false);
 } finally { rmSync(home, { recursive: true, force: true }); }
});
