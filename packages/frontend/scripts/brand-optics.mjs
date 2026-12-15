// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Pads each brand file's viewBox so every mark carries the same ink inside its box: a filled tile
// and a thin glyph read as one size, and no page ships a scale table (#1239).
// Run after adding or replacing a file in src/assets/brands: `pnpm --filter @prismalens/frontend brand:optics`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "src/assets/brands");
/** Ink share a mark keeps at full size; a fuller one shrinks toward it, a filled tile only to MIN. */
const TARGET = 0.45;
const MIN = 0.85;
/** The drawn viewBox before padding, kept on the root so a rerun measures the owner's drawing. */
const ORIGINAL = "data-optics-viewbox";

// Keep owner-sized and verbatim artwork on its supplied canvas.
const brands = fs.readFileSync(path.join(root, "src/assets/brands.ts"), "utf8");
const ownSize = new Set(
	[
		...brands.matchAll(
			/files:\s*\{\s*light:\s*"([^"]+)",\s*dark:\s*"([^"]+)"\s*\}[^{}]*(?:min:|verbatim:\s*true)/g,
		),
	].flatMap((m) => [m[1], m[2]]),
);

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const setAttr = (tag, name, value) =>
	attr(tag, name) === undefined
		? tag.replace(/^<svg/, `<svg ${name}="${value}"`)
		: tag.replace(new RegExp(`\\s${name}="[^"]*"`), ` ${name}="${value}"`);
const dropAttr = (tag, name) =>
	tag.replace(new RegExp(`\\s${name}="[^"]*"`), "");
const round = (n) => Math.round(n * 1000) / 1000;

const browser = await chromium.launch();
const page = await browser.newPage();
const changed = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".svg"))) {
	const file = path.join(dir, f);
	const svg = fs.readFileSync(file, "utf8");
	const tag = svg.match(/<svg\b[^>]*>/)?.[0];
	if (!tag) throw new Error(`${f}: no <svg> root`);
	const drawn = attr(tag, ORIGINAL) ?? attr(tag, "viewBox");
	if (!drawn) throw new Error(`${f}: no viewBox`);
	const plain = dropAttr(setAttr(tag, "viewBox", drawn), ORIGINAL);
	let scale = 1;
	if (!ownSize.has(f.replace(/\.svg$/, ""))) {
		const ink = await page.evaluate(
			async (src) => {
				const img = new Image();
				img.src = src;
				await img.decode();
				const N = 256;
				const c = document.createElement("canvas");
				c.width = c.height = N;
				const g = c.getContext("2d");
				const s = Math.min(N / img.naturalWidth, N / img.naturalHeight);
				const w = img.naturalWidth * s;
				const h = img.naturalHeight * s;
				g.drawImage(img, (N - w) / 2, (N - h) / 2, w, h);
				const d = g.getImageData(0, 0, N, N).data;
				let sum = 0;
				for (let i = 3; i < d.length; i += 4) sum += d[i] / 255;
				return sum / (N * N);
			},
			`data:image/svg+xml;base64,${Buffer.from(svg.replace(tag, plain)).toString("base64")}`,
		);
		scale =
			Math.round(Math.min(1, Math.max(MIN, Math.sqrt(TARGET / ink))) * 100) /
			100;
	}
	let next = plain;
	if (scale < 1) {
		const [x, y, w, h] = drawn
			.trim()
			.split(/[\s,]+/)
			.map(Number);
		const pw = w / scale;
		const ph = h / scale;
		const box = [x - (pw - w) / 2, y - (ph - h) / 2, pw, ph]
			.map(round)
			.join(" ");
		next = setAttr(setAttr(plain, "viewBox", box), ORIGINAL, drawn);
	}
	if (next !== tag) {
		fs.writeFileSync(file, svg.replace(tag, next));
		changed.push(`${f} ${scale}`);
	}
}
await browser.close();
console.log(
	`brand optics: ${changed.length ? changed.join(", ") : "no change"}`,
);
