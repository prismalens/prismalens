// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Whether a path is on a local disk, decided from text alone: nothing here opens a path (#1239 (b) 1).
 * A path classified not local is never opened by the scan.
 */

export interface Mount {
	mountPoint: string;
	fsType: string;
	superOptions: string;
}

export interface LocalContext {
	platform: NodeJS.Platform;
	/** Windows: drive letters the volume call lists as `Fixed`; null when the call failed. */
	fixedDrives: ReadonlySet<string> | null;
	/** Windows: `%SystemDrive%`'s letter, always local, and the only local one when the volume list failed. */
	systemDrive: string;
	/** Linux: `/proc/self/mountinfo`; null when missing or unparsable. */
	mounts: readonly Mount[] | null;
	home: string;
}

export type Locality =
	| { local: true; path: string }
	| { local: false; why: "path-form" | "drive" | "mount" | "remote-folder" };

/** Linux filesystem types that live on this machine (#1239 (b) 1); `overlay` also needs local layers. */
const LOCAL_FS = new Set([
	"ext2",
	"ext3",
	"ext4",
	"xfs",
	"btrfs",
	"bcachefs",
	"zfs",
	"f2fs",
	"jfs",
	"reiserfs",
	"tmpfs",
	"ramfs",
	"overlay",
	"squashfs",
	"vfat",
	"msdos",
	"exfat",
	"ntfs",
	"ntfs3",
	"fuseblk",
	"hfsplus",
	"ecryptfs",
]);

/** macOS folders that are network or sync-client mounts by convention; a read there may download. */
const MAC_REMOTE = [
	"/Network/",
	"/net/",
	"/home/",
	"/System/Volumes/Data/home/",
];

export function classifyPath(input: string, ctx: LocalContext): Locality {
	if (ctx.platform === "win32") return classifyWindows(input, ctx);
	if (!input.startsWith("/") || input.startsWith("//"))
		return { local: false, why: "path-form" };
	if (ctx.platform === "darwin") return classifyMac(input, ctx);
	return classifyLinux(input, ctx, 0);
}

function classifyWindows(input: string, ctx: LocalContext): Locality {
	let p = input.replace(/\//g, "\\");
	// `\\?\X:\` is a long-path form of `X:\`; every other `\\` form names a device, volume or share.
	const long = /^\\\\\?\\([A-Za-z]:\\.*)$/.exec(p);
	if (long?.[1]) p = long[1];
	else if (p.startsWith("\\\\")) return { local: false, why: "path-form" };
	const drive = /^([A-Za-z]):\\/.exec(p);
	if (!drive?.[1]) return { local: false, why: "path-form" };
	const letter = drive[1].toUpperCase();
	// The system drive is local even when a volume list misses it (an empty or partial answer).
	return letter === ctx.systemDrive.toUpperCase() ||
		ctx.fixedDrives?.has(letter)
		? { local: true, path: p }
		: { local: false, why: "drive" };
}

function classifyMac(p: string, ctx: LocalContext): Locality {
	const under = (prefix: string) =>
		p === prefix.slice(0, -1) || p.startsWith(prefix);
	const home = ctx.home.replace(/\/+$/, "");
	if (
		MAC_REMOTE.some(under) ||
		/^\/Volumes\/[^/]+/.test(p) ||
		under(`${home}/Library/CloudStorage/`) ||
		under(`${home}/Library/Mobile Documents/`)
	)
		return { local: false, why: "remote-folder" };
	return { local: true, path: p };
}

function classifyLinux(p: string, ctx: LocalContext, depth: number): Locality {
	if (!ctx.mounts || depth > 4) return { local: false, why: "mount" };
	for (const m of ctx.mounts) {
		const mp = m.mountPoint;
		const prefixes =
			mp === "/" || p === mp || p.startsWith(`${mp.replace(/\/+$/, "")}/`);
		if (!prefixes) continue;
		if (!LOCAL_FS.has(m.fsType)) return { local: false, why: "mount" };
		if (m.fsType === "overlay") {
			const layers = overlayLayers(m.superOptions);
			if (
				layers.length === 0 ||
				layers.some((l) => !classifyLinux(l, ctx, depth + 1).local)
			)
				return { local: false, why: "mount" };
		}
	}
	return { local: true, path: p };
}

/** `lowerdir` (colon-separated), `upperdir` and `workdir` from an overlay's super options. */
function overlayLayers(options: string): string[] {
	const layers: string[] = [];
	for (const opt of options.split(",")) {
		const eq = opt.indexOf("=");
		if (eq < 0) continue;
		const key = opt.slice(0, eq);
		const value = opt.slice(eq + 1);
		if (key === "lowerdir")
			layers.push(
				...value
					.split(/(?<!\\):/)
					.map((l) => l.replace(/\\:/g, ":"))
					.filter(Boolean),
			);
		else if (key === "upperdir" || key === "workdir") layers.push(value);
	}
	return layers;
}

/** mountinfo escapes space, tab, newline and backslash as octal (`\040`). */
const unescapeOctal = (s: string) =>
	s.replace(/\\([0-7]{3})/g, (_, o: string) =>
		String.fromCharCode(Number.parseInt(o, 8)),
	);

/** `/proc/self/mountinfo` (proc(5)): null when no line parses. */
export function parseMountinfo(text: string): Mount[] | null {
	const mounts: Mount[] = [];
	for (const line of text.split("\n")) {
		const dash = line.indexOf(" - ");
		if (dash < 0) continue;
		const left = line.slice(0, dash).split(" ");
		const right = line.slice(dash + 3).split(" ");
		const mountPoint = left[4];
		const fsType = right[0];
		if (!mountPoint || !fsType) continue;
		mounts.push({
			mountPoint: unescapeOctal(mountPoint),
			fsType,
			superOptions: unescapeOctal(right[2] ?? ""),
		});
	}
	return mounts.length ? mounts : null;
}

/**
 * The volume call's JSON: the letters listed with `DriveType` `Fixed`. Null when the
 * output is anything else, so the caller falls back to the system drive alone.
 */
export function parseVolumes(stdout: string): Set<string> | null {
	let value: unknown;
	try {
		value = JSON.parse(stdout.trim());
	} catch {
		return null;
	}
	const list = Array.isArray(value) ? value : [value];
	const fixed = new Set<string>();
	for (const v of list) {
		if (!v || typeof v !== "object") return null;
		const { DriveLetter, DriveType } = v as Record<string, unknown>;
		// ConvertTo-Json writes a [char] as a string and an enum as its name or number (Fixed is 3).
		if (typeof DriveLetter !== "string" || !/^[A-Za-z]$/.test(DriveLetter))
			continue;
		if (DriveType === "Fixed" || DriveType === 3)
			fixed.add(DriveLetter.toUpperCase());
	}
	return fixed;
}

/**
 * Every drive letter with its .NET `DriveType`; a mapped share reads Network (4), never Fixed.
 * `DriveInfo` answers in well under a second where a cold `Get-Volume` took over two (IMPORT1).
 */
export const VOLUME_COMMAND =
	"ConvertTo-Json -Compress -InputObject @([System.IO.DriveInfo]::GetDrives() | ForEach-Object { @{ DriveLetter = $_.Name.Substring(0,1); DriveType = [int]$_.DriveType } })";
