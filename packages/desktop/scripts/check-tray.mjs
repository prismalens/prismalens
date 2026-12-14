import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const TRAY_SUFFIX = join("resources", "app.asar", "assets", "tray.png");

/**
 * Verifies the Windows tray-smoke.json evidence written by Electron before the smoke PNG.
 * Resolves 8.3 short names on the installed executable directory without touching asar inner paths.
 */
export function checkTraySmoke({ check, workspace, exePath }) {
	const trayFile = join(workspace, "tray-smoke.json");
	const exists = existsSync(trayFile);
	check(exists, `tray-smoke.json exists at ${trayFile}`);
	if (!exists) return;

	const raw = readFileSync(trayFile, "utf8");
	console.log(`tray-smoke.json: ${raw.trim()}`);

	let data;
	try {
		data = JSON.parse(raw);
	} catch (err) {
		check(false, `tray-smoke.json is valid JSON (${err.message})`);
		return;
	}
	const isObj =
		data !== null && typeof data === "object" && !Array.isArray(data);
	check(isObj, "tray-smoke.json is a JSON object");
	if (!isObj) return;

	check(data.ready === true, `tray ready is true (${data.ready})`);
	check(data.created === true, `tray created is true (${data.created})`);
	check(data.empty === false, `tray empty is false (${data.empty})`);
	check(
		data.size?.width === 16 && data.size?.height === 16,
		`tray size is 16x16 (${data.size?.width}x${data.size?.height})`,
	);
	check(
		data.assets?.["tray.png"] === true && data.assets?.["tray@2x.png"] === true,
		`tray assets tray.png & tray@2x.png are true (${JSON.stringify(data.assets)})`,
	);

	const boundsOk =
		data.bounds !== null &&
		typeof data.bounds === "object" &&
		!Array.isArray(data.bounds) &&
		["x", "y", "width", "height"].every(
			(k) =>
				typeof data.bounds[k] === "number" && Number.isFinite(data.bounds[k]),
		);
	check(
		boundsOk,
		`tray bounds has numeric x,y,width,height (${JSON.stringify(data.bounds)})`,
	);

	const expectedDir = realpathSync.native(
		dirname(realpathSync.native(exePath)),
	);
	const expectedPath = join(expectedDir, TRAY_SUFFIX);
	let pathMatches = false;
	if (
		typeof data.path === "string" &&
		data.path.toLowerCase().endsWith(`\\${TRAY_SUFFIX.toLowerCase()}`)
	) {
		const prefix = data.path.slice(
			0,
			data.path.length - TRAY_SUFFIX.length - 1,
		);
		if (existsSync(prefix)) {
			pathMatches =
				realpathSync.native(prefix).toLowerCase() === expectedDir.toLowerCase();
		}
	}
	check(pathMatches, `tray path matches ${expectedPath} (got ${data.path})`);
}
