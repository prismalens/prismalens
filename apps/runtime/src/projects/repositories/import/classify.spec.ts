// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	classifyPath,
	type LocalContext,
	parseMountinfo,
	parseVolumes,
	VOLUME_COMMAND,
} from "./classify.js";

const MOUNTINFO = [
	"22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw",
	"30 22 0:40 / /mnt/nfs rw - nfs4 server:/export rw,vers=4.2",
	"31 22 0:41 / /net rw - autofs /etc/auto.net rw",
	"32 22 0:42 / /mnt/wsl rw - 9p drvfs rw,aname=drvfs",
	"33 22 0:43 / /mnt/c rw - drvfs C:\\134 rw",
	"34 22 8:2 / /data rw - nfs srv:/data rw",
	"35 34 8:3 / /data/local rw - ext4 /dev/sdb1 rw",
	"36 22 0:44 / /srv/ov rw - overlay overlay rw,lowerdir=/mnt/nfs/lower,upperdir=/var/up,workdir=/var/work",
	"37 22 0:45 / /srv/ok rw - overlay overlay rw,lowerdir=/var/lower,upperdir=/var/up,workdir=/var/work",
	"38 22 8:4 / /mnt/my\\040disk rw - ext4 /dev/sdc1 rw",
	"39 22 0:46 / /mnt/share\\040x rw shared:5 - cifs //h/s rw",
	"40 22 0:47 / /mnt/vfs rw - virtiofs tag rw",
].join("\n");

const VOLUMES = JSON.stringify([
	{ DriveLetter: "C", DriveType: "Fixed" },
	{ DriveLetter: "D", DriveType: "Fixed" },
	{ DriveLetter: "F", DriveType: "Removable" },
	{ DriveLetter: "E", DriveType: "CD-ROM" },
]);

const linux = (mounts = parseMountinfo(MOUNTINFO)): LocalContext => ({
	platform: "linux",
	fixedDrives: null,
	systemDrive: "C",
	mounts,
	home: "/home/u",
});
const windows = (fixedDrives = parseVolumes(VOLUMES)): LocalContext => ({
	platform: "win32",
	fixedDrives,
	systemDrive: "C",
	mounts: null,
	home: "C:\\Users\\u",
});
const mac: LocalContext = {
	platform: "darwin",
	fixedDrives: null,
	systemDrive: "C",
	mounts: null,
	home: "/Users/u",
};

describe("parseMountinfo (#1239 (b) 1)", () => {
	it("reads mount point, type and super options of every line, decoding octal escapes", () => {
		const m = parseMountinfo(MOUNTINFO);
		expect(m?.length).toBe(12);
		expect(m?.[1]).toEqual({ mountPoint: "/mnt/nfs", fsType: "nfs4", superOptions: "rw,vers=4.2" });
		expect(m?.[9]).toEqual({ mountPoint: "/mnt/my disk", fsType: "ext4", superOptions: "rw" });
		expect(m?.[10]).toEqual({ mountPoint: "/mnt/share x", fsType: "cifs", superOptions: "rw" });
		expect(m?.[7]?.superOptions).toBe("rw,lowerdir=/mnt/nfs/lower,upperdir=/var/up,workdir=/var/work");
	});

	it("answers null for text that is not mountinfo", () => {
		expect(parseMountinfo("not a mount table")).toBe(null);
	});
});

describe("parseVolumes (#1239 (b) 1, 8)", () => {
	it("keeps only the letters listed as Fixed", () => {
		expect([...(parseVolumes(VOLUMES) ?? [])].sort()).toEqual(["C", "D"]);
	});

	it("answers null for non-JSON output, an error line, or nothing", () => {
		expect(parseVolumes("Get-Volume : Access is denied.")).toBe(null);
		expect(parseVolumes("")).toBe(null);
		expect(parseVolumes("<html>")).toBe(null);
	});

	it("classifies DriveInfo fixed drives as local", () => {
		const fixed = parseVolumes(JSON.stringify([{ DriveLetter: "E", DriveType: 3 }]));
		expect(classifyPath("E:\\work", windows(fixed))).toEqual({ local: true, path: "E:\\work" });
		expect(VOLUME_COMMAND).toContain("System.IO.DriveInfo");
	});

	it.skip("parses the call's output on a Windows host with Constrained Language Mode enforced: needs a CLM-enforced Windows CI leg", () => {});
});

describe("classifyPath: path forms on every OS (#1239 (b) 1)", () => {
	it.each([
		"\\\\host\\share\\x",
		"//host/share/x",
		"\\\\?\\UNC\\host\\share\\x",
		"\\\\.\\C:\\x",
		"\\\\?\\Volume{0b1c2d3e-0000-0000-0000-000000000000}\\x",
		"relative\\code",
	])("refuses %s as path-form on Windows and Linux", (p) => {
		expect(classifyPath(p, windows())).toEqual({ local: false, why: "path-form" });
		expect(classifyPath(p, linux())).toEqual({ local: false, why: "path-form" });
	});

	it("reads \\\\?\\X:\\ as X:\\", () => {
		expect(classifyPath("\\\\?\\C:\\Code\\App", windows())).toEqual({ local: true, path: "C:\\Code\\App" });
	});
});

describe("classifyPath on Windows (#1239 (b) 1, 7, 8)", () => {
	it("counts a drive listed Fixed as local", () => {
		expect(classifyPath("C:\\Code\\App", windows())).toEqual({ local: true, path: "C:\\Code\\App" });
		expect(classifyPath("D:\\work", windows())).toEqual({ local: true, path: "D:\\work" });
	});

	it("refuses Z:\\ absent from the volume list and F:\\ listed Removable", () => {
		expect(classifyPath("Z:\\x", windows())).toEqual({ local: false, why: "drive" });
		expect(classifyPath("F:\\x", windows())).toEqual({ local: false, why: "drive" });
		expect(classifyPath("E:\\x", windows())).toEqual({ local: false, why: "drive" });
	});

	it("leaves only %SystemDrive% local when the volume call failed, timed out or printed non-JSON", () => {
		const failed = windows(parseVolumes("not json"));
		expect(classifyPath("C:\\Code\\App", failed)).toEqual({ local: true, path: "C:\\Code\\App" });
		expect(classifyPath("D:\\work", failed)).toEqual({ local: false, why: "drive" });
		const none = windows(null);
		expect(classifyPath("D:\\work", none)).toEqual({ local: false, why: "drive" });
	});

	it("counts the system drive C:\\ local when the volume list is empty or misses it", () => {
		expect(classifyPath("C:\\x", windows(new Set()))).toEqual({ local: true, path: "C:\\x" });
		expect(classifyPath("C:\\x", windows(new Set(["D"])))).toEqual({ local: true, path: "C:\\x" });
	});

	it("refuses another drive as drive when the volume list is empty or misses it", () => {
		expect(classifyPath("D:\\x", windows(new Set()))).toEqual({ local: false, why: "drive" });
		expect(classifyPath("E:\\x", windows(new Set(["D"])))).toEqual({ local: false, why: "drive" });
	});

	it("counts only the system drive local when the volume list is null", () => {
		expect(classifyPath("C:\\x", windows(null))).toEqual({ local: true, path: "C:\\x" });
		expect(classifyPath("D:\\x", windows(null))).toEqual({ local: false, why: "drive" });
	});

	it("answers the same for the same inputs", () => {
		expect(classifyPath("Z:\\x", windows())).toEqual(classifyPath("Z:\\x", windows()));
	});
});

describe("classifyPath on Linux (#1239 (b) 1, 7)", () => {
	it.each([
		["/mnt/nfs/proj", "nfs4"],
		["/net/host/x", "autofs"],
		["/mnt/wsl/x", "9p"],
		["/mnt/c/Users/x", "drvfs"],
		["/mnt/vfs/x", "virtiofs"],
		["/data/local/x", "a local ext4 covered by an nfs mount"],
		["/srv/ov/x", "an overlay whose lowerdir is on nfs4"],
		["/mnt/share x/y", "cifs at an escaped mount point"],
	])("refuses %s (%s) as mount", (p) => {
		expect(classifyPath(p, linux())).toEqual({ local: false, why: "mount" });
	});

	it.each(["/home/u/code/app", "/srv/ok/x", "/mnt/my disk/y"])("counts %s local", (p) => {
		expect(classifyPath(p, linux())).toEqual({ local: true, path: p });
	});

	it("counts nothing local when mountinfo is missing or unparsable", () => {
		expect(classifyPath("/home/u/code/app", linux(null))).toEqual({ local: false, why: "mount" });
		expect(classifyPath("/home/u/code/app", linux(parseMountinfo("garbage")))).toEqual({ local: false, why: "mount" });
	});
});

describe("classifyPath on macOS (#1239 (b) 1, 7)", () => {
	it.each([
		"/Volumes/NAS/x",
		"/Volumes/NAS",
		"/Users/u/Library/CloudStorage/x",
		"/Users/u/Library/Mobile Documents/x",
		"/Network/Servers/x",
		"/net/host/x",
		"/home/x",
		"/System/Volumes/Data/home/x",
	])("refuses %s without a child process", (p) => {
		expect(classifyPath(p, mac)).toEqual({ local: false, why: "remote-folder" });
	});

	it("counts a folder in the home local", () => {
		expect(classifyPath("/Users/u/code/app", mac)).toEqual({ local: true, path: "/Users/u/code/app" });
	});
});
