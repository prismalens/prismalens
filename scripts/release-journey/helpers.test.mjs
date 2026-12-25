// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	apparmorFix,
	checkboxesOf,
	codexRollout,
	desktopExec,
	isOffHost,
	lsofOffHost,
	openedOffHost,
	readSamples,
	renderReport,
	straceOffHost,
	sumOf,
} from "./lib.mjs";

const sorted = (list) => [...list].sort();

test("codexRollout writes one newline-terminated session_meta line whose cwd keeps Windows backslashes", () => {
	assert.equal(
		codexRollout("C:\\Users\\u\\repos\\seed-alpha"),
		'{"type":"session_meta","payload":{"cwd":"C:\\\\Users\\\\u\\\\repos\\\\seed-alpha"}}\n',
	);
});

test("codexRollout keeps a POSIX cwd with spaces and quotes as JSON", () => {
	assert.equal(
		codexRollout('/home/u/my "repo"'),
		'{"type":"session_meta","payload":{"cwd":"/home/u/my \\"repo\\""}}\n',
	);
});

test("checkboxesOf returns every checkbox with a ref in order, name verbatim, checked as a boolean and ref prefixed with @", () => {
	const snapshot = [
		"- generic [ref=e1]:",
		'  - checkbox "seed-alpha ~\\\\repos\\\\seed-alpha" [checked=true, ref=e35]',
		"  - LabelText [ref=e36]: seed-alpha",
		'  - checkbox "seed beta" [checked=false, ref=e18]',
		'  - button "Add" [ref=e40]',
		'  - checkbox "no ref" [checked=true]',
		'- checkbox "x" [checked=false, ref=e7]',
	].join("\n");
	assert.deepEqual(checkboxesOf(snapshot), [
		{ name: "seed-alpha ~\\\\repos\\\\seed-alpha", checked: true, ref: "@e35" },
		{ name: "seed beta", checked: false, ref: "@e18" },
		{ name: "x", checked: false, ref: "@e7" },
	]);
});

test("checkboxesOf returns an empty list for a snapshot without checkboxes", () => {
	assert.deepEqual(checkboxesOf('- button "Add" [ref=e40]\n'), []);
});

test("isOffHost is false for IPv4 loopback across 127/8 with a numeric or string port", () => {
	assert.equal(isOffHost("127.0.0.1", 8080), false);
	assert.equal(isOffHost("127.1.2.3", "443"), false);
});

test("isOffHost is false for ::1 and ::ffff:127.x with or without brackets", () => {
	assert.equal(isOffHost("::1", 443), false);
	assert.equal(isOffHost("[::1]", "443"), false);
	assert.equal(isOffHost("::ffff:127.0.0.1", 443), false);
	assert.equal(isOffHost("[::ffff:127.0.0.1]", 443), false);
});

test("isOffHost is false for the unspecified ends 0.0.0.0, ::, [::] and *", () => {
	assert.equal(isOffHost("0.0.0.0", 3000), false);
	assert.equal(isOffHost("::", 3000), false);
	assert.equal(isOffHost("[::]", "3000"), false);
	assert.equal(isOffHost("*", 3000), false);
});

test("isOffHost is true for public, private-LAN, mapped-public and IPv6 addresses with or without brackets", () => {
	assert.equal(isOffHost("104.16.1.34", 443), true);
	assert.equal(isOffHost("192.168.1.5", "443"), true);
	assert.equal(isOffHost("128.0.0.1", 443), true);
	assert.equal(isOffHost("::ffff:104.16.1.34", 443), true);
	assert.equal(isOffHost("2606:4700::1", 443), true);
	assert.equal(isOffHost("[2606:4700::1]", "443"), true);
});

test("isOffHost is true for port 53 even to a loopback resolver, numeric or string", () => {
	assert.equal(isOffHost("127.0.0.53", 53), true);
	assert.equal(isOffHost("127.0.0.1", "53"), true);
	assert.equal(isOffHost("[::1]", 53), true);
});

const straceConnect4 = (pid, fd, addr, port, result = "= 0") =>
	`${pid} connect(${fd}, {sa_family=AF_INET, sin_port=htons(${port}), sin_addr=inet_addr("${addr}")}, 16) ${result}`;

test("straceOffHost returns unique off-host IPv4 and unbracketed IPv6 connects, skipping loopback and AF_UNIX", () => {
	const log = [
		straceConnect4(
			1234,
			23,
			"104.16.1.34",
			443,
			"= -1 EINPROGRESS (Operation now in progress)",
		),
		'1234 connect(24, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2606:4700::1", &sin6_addr), sin6_scope_id=0}, 28) = 0',
		'1234 connect(25, {sa_family=AF_UNIX, sun_path="/run/x.sock"}, 110) = 0',
		straceConnect4(1234, 26, "127.0.0.1", 8080),
		'1234 connect(27, {sa_family=AF_INET6, sin6_port=htons(8080), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::1", &sin6_addr), sin6_scope_id=0}, 28) = 0',
		straceConnect4(1235, 28, "104.16.1.34", 443),
	].join("\n");
	assert.deepEqual(sorted(straceOffHost(log)), [
		"104.16.1.34:443",
		"2606:4700::1:443",
	]);
});

test("straceOffHost counts a connect to a loopback resolver on port 53", () => {
	const log = straceConnect4(1234, 5, "127.0.0.53", 53);
	assert.deepEqual(straceOffHost(log), ["127.0.0.53:53"]);
});

test("straceOffHost ignores a pid's connects after its execve but keeps its earlier ones and other pids'", () => {
	const log = [
		straceConnect4(1300, 3, "1.1.1.1", 443),
		'1300 execve("/usr/bin/git", ["git", "status"], 0x7ffd /* 20 vars */) = 0',
		straceConnect4(1300, 4, "140.82.112.3", 443),
		straceConnect4(1234, 5, "151.101.1.1", 443),
	].join("\n");
	assert.deepEqual(sorted(straceOffHost(log)), [
		"1.1.1.1:443",
		"151.101.1.1:443",
	]);
});

test("straceOffHost keeps a pid's later connects after an execve that failed with ENOENT", () => {
	const log = [
		'1300 execve("/snap/bin/git", ["git", "status"], 0x7ffd /* 20 vars */) = -1 ENOENT (No such file or directory)',
		straceConnect4(1300, 4, "140.82.112.3", 443),
	].join("\n");
	assert.deepEqual(straceOffHost(log), ["140.82.112.3:443"]);
});

test("straceOffHost keeps a pid's later connects after a split execve that resumed with ENOENT", () => {
	const log = [
		'1300 execve("/snap/bin/git", ["git", "status"], 0x7ffd /* 20 vars */ <unfinished ...>',
		straceConnect4(1234, 5, "151.101.1.1", 443),
		"1300 <... execve resumed>) = -1 ENOENT (No such file or directory)",
		straceConnect4(1300, 4, "140.82.112.3", 443),
	].join("\n");
	assert.deepEqual(sorted(straceOffHost(log)), [
		"140.82.112.3:443",
		"151.101.1.1:443",
	]);
});

test("straceOffHost ignores a pid's connects after a split execve that resumed with 0, keeping other pids'", () => {
	const log = [
		'1300 execve("/usr/bin/git", ["git", "status"], 0x7ffd /* 20 vars */ <unfinished ...>',
		straceConnect4(1234, 5, "151.101.1.1", 443),
		"1300 <... execve resumed>) = 0",
		straceConnect4(1300, 4, "140.82.112.3", 443),
	].join("\n");
	assert.deepEqual(straceOffHost(log), ["151.101.1.1:443"]);
});

test("straceOffHost reports the address of a sendmmsg to a loopback resolver on port 53", () => {
	const log =
		'1234 sendmmsg(5, [{msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.53")}, msg_namelen=16, msg_iov=[{iov_base="x", iov_len=32}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, msg_len=32}], 1, MSG_NOSIGNAL) = 1';
	assert.deepEqual(straceOffHost(log), ["127.0.0.53:53"]);
});

test("straceOffHost returns an empty list for a log with no off-host connects", () => {
	assert.deepEqual(straceOffHost(straceConnect4(1, 3, "127.0.0.1", 80)), []);
});

const lsofLine = (fd, name) => `node 4242 u ${fd} IPv4 0x1 0t0 TCP ${name}`;

test("lsofOffHost returns unique off-host remote ends, IPv6 bracketed, skipping loopback and listening lines", () => {
	const text = [
		"COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME",
		lsofLine("23u", "192.168.1.5:50000->104.16.1.34:443 (ESTABLISHED)"),
		"node 4242 u 24u IPv6 0x2 0t0 TCP [fe80::1]:50001->[2606:4700::1]:443 (ESTABLISHED)",
		lsofLine("25u", "127.0.0.1:50002->127.0.0.1:8080 (ESTABLISHED)"),
		lsofLine("26u", "127.0.0.1:3000 (LISTEN)"),
		"node 4242 u 27u IPv6 0x3 0t0 TCP *:4000 (LISTEN)",
		lsofLine("28u", "192.168.1.5:50003->104.16.1.34:443 (ESTABLISHED)"),
		"node 4242 u 29u IPv6 0x4 0t0 TCP [::1]:50004->[::1]:9000 (ESTABLISHED)",
	].join("\n");
	assert.deepEqual(sorted(lsofOffHost(text)), [
		"104.16.1.34:443",
		"[2606:4700::1]:443",
	]);
});

test("lsofOffHost counts a UDP query to a loopback resolver on port 53", () => {
	const text =
		"node 4242 u 30u IPv4 0x5 0t0 UDP 127.0.0.1:50005->127.0.0.53:53";
	assert.deepEqual(lsofOffHost(text), ["127.0.0.53:53"]);
});

test("openedOffHost reports a new local port to a known remote but not a pair already open before or a loopback one", () => {
	const before = [
		lsofLine("23u", "192.168.1.5:50000->104.16.1.34:443 (ESTABLISHED)"),
		lsofLine("22u", "192.168.1.5:50020->151.101.1.1:443 (ESTABLISHED)"),
	].join("\n");
	const during = [
		before,
		lsofLine("24u", "192.168.1.5:50010->104.16.1.34:443 (ESTABLISHED)"),
		lsofLine("25u", "127.0.0.1:50011->127.0.0.1:8080 (ESTABLISHED)"),
	].join("\n");
	assert.deepEqual(openedOffHost(before, during), ["104.16.1.34:443"]);
});

test("openedOffHost reads bracketed per-line tokens and returns only the new pair's remote", () => {
	const before = "[10.0.0.2]:50000->[104.16.1.34]:443\n";
	const during =
		"[10.0.0.2]:50000->[104.16.1.34]:443\n[10.0.0.2]:50001->[2606:4700::1]:443\n";
	assert.deepEqual(openedOffHost(before, during), ["[2606:4700::1]:443"]);
});

test("openedOffHost returns an empty list when during holds only pairs from before", () => {
	const before = lsofLine(
		"23u",
		"192.168.1.5:50000->104.16.1.34:443 (ESTABLISHED)",
	);
	assert.deepEqual(openedOffHost(before, before), []);
});

const pairA = "[10.0.0.2]:50000->[104.16.1.34]:443";
const pairB = "[10.0.0.2]:50001->[2606:4700::1]:443";
const lsofPair = lsofLine("23u", "127.0.0.1:6473->127.0.0.1:5 (ESTABLISHED)");

test("readSamples splits CRLF output at from into before and during, without sample, failed or empty lines, counting from there", () => {
	const head = [pairA, "sample", "failed", "", ""].join("\r\n");
	const tail = [pairA, lsofPair, "sample", pairB, "sample", ""].join("\r\n");
	assert.deepEqual(readSamples(head + tail, head.length), {
		before: pairA,
		during: [pairA, lsofPair, pairB].join("\n"),
		samples: 2,
		failures: 0,
	});
});

test("readSamples reads LF output, counts a pass with no connection lines as a sample and each failed line as a failure", () => {
	const head = `${pairA}\nsample\n`;
	const tail = ["sample", "failed", pairB, "sample", "failed", ""].join("\n");
	assert.deepEqual(readSamples(head + tail, head.length), {
		before: pairA,
		during: pairB,
		samples: 2,
		failures: 2,
	});
});

test("readSamples counts 0 samples and 0 failures when none follow from, even with both before it", () => {
	const head = [pairA, "failed", "sample", "sample", ""].join("\n");
	const text = `${head}${pairB}\n`;
	assert.deepEqual(readSamples(text, head.length), {
		before: pairA,
		during: pairB,
		samples: 0,
		failures: 0,
	});
});

test("readSamples reads the whole text as during when from is omitted", () => {
	const text = [pairA, "sample", lsofPair, "failed", "sample", ""].join("\r\n");
	assert.deepEqual(readSamples(text), {
		before: "",
		during: [pairA, lsofPair].join("\n"),
		samples: 2,
		failures: 1,
	});
});

const apparmorCommand =
	"sudo install -m 644 '/home/u/.local/share/prismalens/desktop/apparmor-profile' '/etc/apparmor.d/prismalens' && sudo apparmor_parser -r '/etc/apparmor.d/prismalens'";

test("apparmorFix returns the trimmed install-and-load command from between the installer's warning lines", () => {
	const output = [
		"  ✔ PrismaLens 0.5.8 installed",
		"  → Desktop app skipped: Ubuntu restricts the user namespaces the app's sandbox needs",
		"  ! To add the app, run this once in a terminal:",
		`      ${apparmorCommand}  `,
		"    then run the installer again. It is Ubuntu's documented fix:",
		"    https://discourse.ubuntu.com/t/noble-numbat-release-notes/39890, Security Improvements",
	].join("\n");
	assert.equal(apparmorFix(output), apparmorCommand);
});

test("apparmorFix keeps a data root with an sh-quoted apostrophe verbatim", () => {
	const command =
		"sudo install -m 644 '/home/o'\\''neil/.local/share/prismalens/desktop/apparmor-profile' '/etc/apparmor.d/prismalens' && sudo apparmor_parser -r '/etc/apparmor.d/prismalens'";
	assert.equal(
		apparmorFix(
			`  ! To add the app, run this once in a terminal:\n      ${command}\n    then run the installer again.\n`,
		),
		command,
	);
});

test("apparmorFix returns an empty string when the output has no install command, even with the removal hint", () => {
	const output = [
		"  ✔ PrismaLens removed",
		"  ! /etc/apparmor.d/prismalens stays; it needs root to remove: sudo apparmor_parser -R '/etc/apparmor.d/prismalens' && sudo rm '/etc/apparmor.d/prismalens'",
	].join("\n");
	assert.equal(apparmorFix(output), "");
});

test("desktopExec reads the [Desktop Entry] Exec and unquotes a quoted launcher path, ignoring an action group's Exec", () => {
	const entry = [
		"[Desktop Entry]",
		"Type=Application",
		"Name=PrismaLens",
		'Exec=/bin/sh "/home/u/.local/share/prismalens/desktop/launch"',
		"Terminal=false",
		"",
		"[Desktop Action new-window]",
		"Exec=/opt/other --new",
	].join("\n");
	assert.deepEqual(desktopExec(entry), [
		"/bin/sh",
		"/home/u/.local/share/prismalens/desktop/launch",
	]);
});

test("desktopExec takes the main group's Exec when an action group with its own Exec comes first, and drops %U", () => {
	const entry = [
		"[Desktop Action new-window]",
		"Exec=/wrong/binary",
		"",
		"[Desktop Entry]",
		"Exec=/opt/PrismaLens/prismalens %U",
	].join("\n");
	assert.deepEqual(desktopExec(entry), ["/opt/PrismaLens/prismalens"]);
});

test("desktopExec decodes the installer's encoding of a path with spaces, quotes, $, backticks, a backslash and a percent, and drops %f", () => {
	// desktop_exec '/home/u/my apps/a "b" $c `d` \e 50%/launch' in scripts/install/install.sh
	const encoded =
		String.raw`"/home/u/my apps/a \\"b\\" \\$c \\` +
		"`" +
		String.raw`d\\` +
		"`" +
		String.raw` \\\\e 50%%/launch"`;
	assert.deepEqual(
		desktopExec(`[Desktop Entry]\nExec=/bin/sh ${encoded} %f\n`),
		["/bin/sh", '/home/u/my apps/a "b" $c `d` \\e 50%/launch'],
	);
});

test("desktopExec turns an unquoted %% into % and drops the %F field code", () => {
	assert.deepEqual(
		desktopExec("[Desktop Entry]\nExec=/opt/app --rate=50%% %F\n"),
		["/opt/app", "--rate=50%"],
	);
});

test("desktopExec returns an empty list when only an action group has an Exec line", () => {
	assert.deepEqual(
		desktopExec(
			"[Desktop Entry]\nName=PrismaLens\n[Desktop Action new]\nExec=/opt/app --new\n",
		),
		[],
	);
});

const hexA = "a".repeat(64);
const hexB = `${"b".repeat(63)}0`;
const hexC = "c".repeat(64);
const hexD = "d".repeat(64);
const hexE = "e".repeat(64);
const sums = [
	`${hexE}  prismalens-0.5.8-linux-x64Ztar.gz`,
	`${hexA}  prismalens-0.5.8-linux-x64.tar.gz`,
	`${hexB} *prismalens-0.5.8-linux-x64.zip`,
	`${hexC}  prismalens-0.5.8-linux-x64.tar.gz.sig`,
	`${hexD}  x-prismalens-0.5.8-linux-arm64.tar.gz`,
].join("\n");

test("sumOf returns the digest for an exact name in text mode, not a regex-like near match", () => {
	assert.equal(sumOf(sums, "prismalens-0.5.8-linux-x64.tar.gz"), hexA);
});

test("sumOf returns the digest for a name listed in binary mode with *", () => {
	assert.equal(sumOf(sums, "prismalens-0.5.8-linux-x64.zip"), hexB);
});

test("sumOf returns an empty string for a name that is only a suffix or a prefix of a listed name, or absent", () => {
	assert.equal(sumOf(sums, "prismalens-0.5.8-linux-arm64.tar.gz"), "");
	assert.equal(sumOf(sums, "prismalens-0.5.8-linux-x64.tar"), "");
	assert.equal(sumOf(sums, "prismalens-0.5.8-darwin-arm64.zip"), "");
});

const reportOf = (extra) =>
	renderReport({
		version: "0.5.8",
		startedAt: "2026-12-03T10:00:00Z",
		steps: [],
		notes: [],
		...extra,
	});

test("renderReport names the given os in the title", () => {
	assert.equal(
		reportOf({ os: "macOS" }).split("\n")[0],
		"# Release journey on macOS: PrismaLens 0.5.8",
	);
});

test("renderReport names Windows in the title when os is omitted", () => {
	assert.equal(
		reportOf({}).split("\n")[0],
		"# Release journey on Windows: PrismaLens 0.5.8",
	);
});
