// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, expect, it } from "vitest";
import { diffShots, summary } from "./ui-shots-diff.mjs";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup() {
 const dir = mkdtempSync(join(process.env.TURBO_CONFIG_DIR_PATH ?? tmpdir(), "shots-"));
 dirs.push(dir);
 const base = join(dir, "base"), head = join(dir, "head"), out = join(dir, "out");
 mkdirSync(base); mkdirSync(head);
 return {base, head, out};
}
function shot(dir: string, name: string, width: number, height: number, value: number) {
 const png = new PNG({width, height});
 for (let i = 0; i < png.data.length; i += 4) { png.data[i] = value; png.data[i+1] = value; png.data[i+2] = value; png.data[i+3] = 255; }
 writeFileSync(join(dir, name), PNG.sync.write(png));
}
it("reports identical, changed, resized, added and removed shots and writes their artifacts", () => {
 const {base, head, out} = setup();
 shot(base, "same.png", 2, 2, 0); shot(head, "same.png", 2, 2, 0);
 shot(base, "change.png", 2, 2, 0); shot(head, "change.png", 2, 2, 0);
 const changed = PNG.sync.read(readFileSync(join(head, "change.png")));
 changed.data.set([255, 255, 255, 255], 0);
 writeFileSync(join(head, "change.png"), PNG.sync.write(changed));
 shot(base, "resize.png", 2, 2, 0); shot(head, "resize.png", 3, 2, 0);
 shot(head, "added.png", 2, 2, 0); shot(base, "removed.png", 2, 2, 0);
 const result = diffShots(base, head, out);
 expect(result).toEqual({unavailable:false, unchanged:1, changed:["change.png (1 px)"], resized:["resize.png (2x2 \u2192 3x2)"], added:["added.png"], removed:["removed.png"]});
 const expected = "## UI shots\n\n4 changed, 1 unchanged.\n\n### Changed\n- change.png (1 px)\n\n### Resized\n- resize.png (2x2 \u2192 3x2)\n\n### Added\n- added.png\n\n### Removed\n- removed.png\n";
 expect(summary(result)).toBe(expected);
 expect(readFileSync(join(out,"summary.md"), "utf8")).toBe(expected);
 expect(readdirSync(out).sort()).toEqual(["added.png", "change.diff.png", "change.png", "resize.png", "summary.md"]);
 const diff = PNG.sync.read(readFileSync(join(out, "change.diff.png")));
 expect([diff.width, diff.height]).toEqual([2, 2]);
 expect(Array.from(diff.data.subarray(0, 4))).toEqual([255, 0, 0, 255]);
 expect(Array.from(diff.data.subarray(4, 8))).not.toEqual([255, 0, 0, 255]);
 expect(Array.from(diff.data.subarray(8, 12))).not.toEqual([255, 0, 0, 255]);
 expect(Array.from(diff.data.subarray(12, 16))).not.toEqual([255, 0, 0, 255]);
 expect(readFileSync(join(out,"change.png"))).toEqual(readFileSync(join(head,"change.png")));
 expect(readFileSync(join(out,"resize.png"))).toEqual(readFileSync(join(head,"resize.png")));
 expect(readFileSync(join(out,"added.png"))).toEqual(readFileSync(join(head,"added.png")));
});
it.each(["missing", "empty"])("reports an unavailable %s baseline", (kind) => {
 const {base, head, out} = setup();
 shot(head, "added.png", 2, 2, 0);
 const result = diffShots(kind === "empty" ? "" : join(base, "missing"), head, out);
 expect(result).toEqual({unavailable:true, unchanged:0, changed:[], resized:[], added:[], removed:[]});
 const expected = "## UI shots\n\nBaseline unavailable: no capture of the base commit to compare with.\n";
 expect(summary(result)).toBe(expected);
 expect(readFileSync(join(out,"summary.md"), "utf8")).toBe(expected);
 expect(readdirSync(out)).toEqual(["summary.md"]);
});
