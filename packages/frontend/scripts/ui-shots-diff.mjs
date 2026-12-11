// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The gallery shots a PR changed, against its base's (UIQ1 item 4): no image is committed,
// both sides are workflow artifacts. Writes only what differs, and a summary.md.
//   node scripts/ui-shots-diff.mjs <base-dir> <head-dir> <out-dir>
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";

/** Every .png under `dir`, by its path relative to it. */
function shots(dir) {
	const out = [];
	const walk = (d) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			if (e.isDirectory()) walk(p);
			else if (e.name.endsWith(".png"))
				out.push(relative(dir, p).replaceAll("\\", "/"));
		}
	};
	walk(dir);
	return out.sort();
}

/**
 * Compares two shot folders and writes the differences to `outDir`: for a changed shot its
 * head image and a diff image, for an added one its head image. A missing base folder makes
 * the whole result "unavailable", never "all added".
 */
export function diffShots(baseDir, headDir, outDir) {
	mkdirSync(outDir, { recursive: true });
	const result = {
		unavailable: !baseDir || !existsSync(baseDir),
		unchanged: 0,
		changed: [],
		resized: [],
		added: [],
		removed: [],
	};
	if (!result.unavailable) {
		const base = new Set(shots(baseDir));
		const head = shots(headDir);
		for (const name of head) {
			const keep = (suffix, from) => {
				const to = join(outDir, name.replace(/\.png$/, suffix));
				mkdirSync(join(to, ".."), { recursive: true });
				if (from) copyFileSync(from, to);
				return to;
			};
			if (!base.has(name)) {
				result.added.push(name);
				keep(".png", join(headDir, name));
				continue;
			}
			base.delete(name);
			const a = PNG.sync.read(readFileSync(join(baseDir, name)));
			const b = PNG.sync.read(readFileSync(join(headDir, name)));
			if (a.width !== b.width || a.height !== b.height) {
				result.resized.push(
					`${name} (${a.width}x${a.height} → ${b.width}x${b.height})`,
				);
				keep(".png", join(headDir, name));
				continue;
			}
			const diff = new PNG({ width: a.width, height: a.height });
			const pixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, {
				threshold: 0.1,
			});
			if (pixels === 0) {
				result.unchanged++;
				continue;
			}
			result.changed.push(`${name} (${pixels} px)`);
			keep(".png", join(headDir, name));
			writeFileSync(keep(".diff.png"), PNG.sync.write(diff));
		}
		result.removed.push(...[...base].sort());
	}
	writeFileSync(join(outDir, "summary.md"), summary(result));
	return result;
}

/** The job summary: what changed, so a reviewer opens only those images. */
export function summary(r) {
	if (r.unavailable)
		return "## UI shots\n\nBaseline unavailable: no capture of the base commit to compare with.\n";
	const list = (title, items) =>
		items.length
			? `\n### ${title}\n${items.map((i) => `- ${i}`).join("\n")}\n`
			: "";
	const moved =
		r.changed.length + r.resized.length + r.added.length + r.removed.length;
	return `## UI shots\n\n${moved} changed, ${r.unchanged} unchanged.\n${list("Changed", r.changed)}${list("Resized", r.resized)}${list("Added", r.added)}${list("Removed", r.removed)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [base, head, out] = process.argv.slice(2);
	if (!head || !out) {
		console.error("usage: ui-shots-diff.mjs <base-dir> <head-dir> <out-dir>");
		process.exit(2);
	}
	const r = diffShots(base, head, out);
	console.log(summary(r));
}
