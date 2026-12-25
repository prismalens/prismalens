// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	fdTagAt,
	gitSubcommand,
	parseCall,
	socketTag,
	splitArgs,
	straceVerdict,
} from "./strace-verdict.mjs";

const OPEN_HOME =
	'1016  openat(AT_FDCWD</root/pl-scan/packages/api>, "/tmp/pl-doctor-1/home", O_RDONLY|O_CLOEXEC) = 30</tmp/pl-doctor-1/home>';
const OPEN_RELATIVE =
	'1016  openat(29</tmp/pl-doctor-1>, "home", O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_DIRECTORY) = 30</tmp/pl-doctor-1/home>';
const API_WRITE =
	'1016  writev(25<TCP:[127.0.0.1:3100->127.0.0.1:51234]>, [{iov_base="HTTP/1.1 200 OK", iov_len=15}], 1) = 15';
const UNIX_WRITE =
	'1016  write(29<UNIX-STREAM:[11802->11803]>, "{\\"jsonrpc\\":\\"2.0\\"}\\n", 129) = 129';
const GIT_EXEC =
	'2001  execve("/w/bin/git", ["git", "rev-parse", "--show-toplevel", "--show-prefix"], 0x7ffd /* 9 vars */) = 0';

/** @param {"scan"|"commit"} phase */
const input = (phase) => ({
	phase,
	apiPort: 3100,
	cwd: "/root/pl-scan/packages/api",
	roots: ["/root/pl-scan", "/tmp/pl-doctor-1"],
	childRoots: ["/w"],
	mustOpen: "/tmp/pl-doctor-1/home",
});
/** A trace that watched its phase, one open under mustOpen and one API response, plus `lines`. */
const verdict = (
	/** @type {"scan"|"commit"} */ phase,
	/** @type {string[]} */ lines,
) => straceVerdict([OPEN_HOME, API_WRITE, ...lines].join("\n"), input(phase));
const kinds = (/** @type {ReturnType<typeof straceVerdict>} */ v) =>
	v.violations.map((x) => x.kind);

test("parseCall reads a plain line, a [pid] line and an unfinished call, and gives null for resumed, signal and exit lines", () => {
	assert.deepEqual(
		parseCall('1234  openat(AT_FDCWD</x>, "/a", O_RDONLY) = 3</a>'),
		{
			pid: 1234,
			name: "openat",
			args: 'AT_FDCWD</x>, "/a", O_RDONLY',
		},
	);
	assert.deepEqual(parseCall('[pid 1234] write(5</l>, "x", 1) = 1'), {
		pid: 1234,
		name: "write",
		args: '5</l>, "x", 1',
	});
	assert.deepEqual(
		parseCall(
			"1096  io_uring_setup(256, {flags=IORING_SETUP_NO_SQARRAY, sq_thread_cpu=0 <unfinished ...>",
		),
		{
			pid: 1096,
			name: "io_uring_setup",
			args: "256, {flags=IORING_SETUP_NO_SQARRAY, sq_thread_cpu=0",
		},
	);
	assert.equal(parseCall("1096  <... openat resumed>) = 3</a>"), null);
	assert.equal(
		parseCall("1016  --- SIGCHLD {si_signo=SIGCHLD, si_pid=2001} ---"),
		null,
	);
	assert.equal(parseCall("2001  +++ exited with 0 +++"), null);
});

test("socketTag splits TCP, UNIX, UDP and TCPv6 tags into proto, local and peer, and gives null for a path", () => {
	assert.deepEqual(socketTag("TCP:[127.0.0.1:3100->127.0.0.1:51234]"), {
		proto: "TCP",
		local: "127.0.0.1:3100",
		peer: "127.0.0.1:51234",
	});
	assert.deepEqual(socketTag("UNIX-STREAM:[11802->11803]"), {
		proto: "UNIX-STREAM",
		local: "11802",
		peer: "11803",
	});
	assert.deepEqual(socketTag("UDP:[10.0.0.4:5000->192.0.2.1:9]"), {
		proto: "UDP",
		local: "10.0.0.4:5000",
		peer: "192.0.2.1:9",
	});
	assert.deepEqual(socketTag("TCPv6:[[::1]:3100->[::1]:5000]"), {
		proto: "TCPv6",
		local: "[::1]:3100",
		peer: "[::1]:5000",
	});
	assert.equal(socketTag("/home/x"), null);
});

test("gitSubcommand skips the values of -c, -C, --git-dir and --work-tree, and gives null with no subcommand", () => {
	assert.equal(
		gitSubcommand([
			"git",
			"-c",
			"a=b",
			"-C",
			"/x",
			"rev-parse",
			"--show-toplevel",
		]),
		"rev-parse",
	);
	assert.equal(
		gitSubcommand([
			"git",
			"--git-dir",
			"/g",
			"--work-tree",
			"/w",
			"symbolic-ref",
			"HEAD",
		]),
		"symbolic-ref",
	);
	assert.equal(gitSubcommand(["git", "--version"]), null);
});

test("a clean scan trace, opens under the roots and one API response, has no violations and exact stats", () => {
	assert.deepEqual(verdict("scan", [OPEN_RELATIVE]), {
		violations: [],
		stats: { calls: 3, openedUnderMustOpen: 2, apiWrites: 1, children: 0 },
	});
});

test("a relative open resolves against its dirfd, else against cwd", () => {
	assert.deepEqual(
		verdict("scan", [
			'1016  openat(29</etc>, "passwd", O_RDONLY) = 31</etc/passwd>',
		]).violations,
		[{ kind: "open", detail: "1016 openat /etc/passwd" }],
	);
	assert.deepEqual(
		verdict("scan", [
			'1016  openat(AT_FDCWD, "../../../../etc/hosts", O_RDONLY) = 31',
		]).violations,
		[{ kind: "open", detail: "1016 openat /etc/hosts" }],
	);
	assert.deepEqual(
		verdict("scan", ['1016  openat(AT_FDCWD, "src/a.ts", O_RDONLY) = 31'])
			.violations,
		[],
	);
});

test("an open outside the roots is a violation for the API; a child that ran execve may also open under childRoots", () => {
	const openW = '2001  openat(AT_FDCWD</w>, "/w/repo/.git/HEAD", O_RDONLY) = 3';
	assert.deepEqual(verdict("commit", [GIT_EXEC, openW]).violations, []);
	assert.deepEqual(
		verdict("commit", [
			'1016  openat(AT_FDCWD</w>, "/w/repo/.git/HEAD", O_RDONLY) = 3',
		]).violations,
		[{ kind: "open", detail: "1016 openat /w/repo/.git/HEAD" }],
	);
	assert.deepEqual(
		kinds(verdict("scan", ['1016  creat("/root/out", 0644) = 3'])),
		["open"],
	);
});

test("socket, connect, bind and listen are violations; a UNIX socket is allowed only in the commit phase", () => {
	const inet =
		"1684  socket(AF_INET, SOCK_STREAM|SOCK_CLOEXEC|SOCK_NONBLOCK, IPPROTO_IP) = 73<TCP:[38659]>";
	const connect =
		'1685  connect(74<TCP:[37349]>, {sa_family=AF_INET, sin_port=htons(9), sin_addr=inet_addr("192.0.2.1")}, 16) = -1 EINPROGRESS';
	const bind =
		"1016  bind(73<TCP:[38659]>, {sa_family=AF_INET, sin_port=htons(0)}, 16) = 0";
	const listen = "1016  listen(73<TCP:[38659]>, 511) = 0";
	assert.deepEqual(kinds(verdict("commit", [inet, connect, bind, listen])), [
		"socket",
		"socket",
		"socket",
		"socket",
	]);
	const pair =
		"1016  socketpair(AF_UNIX, SOCK_STREAM|SOCK_CLOEXEC, 0, [40<UNIX-STREAM:[1]>, 41<UNIX-STREAM:[2]>]) = 0";
	const local = "1016  socket(AF_LOCAL, SOCK_STREAM, 0) = 42<UNIX-STREAM:[3]>";
	assert.deepEqual(kinds(verdict("commit", [pair, local])), []);
	assert.deepEqual(kinds(verdict("scan", [pair, local])), ["socket", "socket"]);
});

test("a send on a non-loopback socket is a violation; a UNIX write is allowed only in commit; a file write is ignored", () => {
	const udp =
		"1736  sendmsg(31<UDP:[192.168.108.92:47993->192.0.2.1:9]>, {msg_name=NULL, ...}, 0) = 1";
	assert.deepEqual(kinds(verdict("scan", [udp])), ["send"]);
	const otherPort =
		'1016  write(25<TCP:[127.0.0.1:4000->127.0.0.1:51234]>, "x", 1) = 1';
	assert.deepEqual(kinds(verdict("scan", [otherPort])), ["send"]);
	const remotePeer =
		'1016  write(25<TCP:[127.0.0.1:3100->10.0.0.9:51234]>, "x", 1) = 1';
	assert.deepEqual(kinds(verdict("scan", [remotePeer])), ["send"]);
	const v6 = '1016  write(26<TCPv6:[[::1]:3100->[::1]:5000]>, "x", 1) = 1';
	assert.equal(verdict("scan", [v6]).stats.apiWrites, 2);
	assert.deepEqual(kinds(verdict("scan", [v6])), []);
	assert.deepEqual(kinds(verdict("scan", [UNIX_WRITE])), ["send"]);
	assert.deepEqual(kinds(verdict("commit", [UNIX_WRITE])), []);
	assert.deepEqual(
		kinds(verdict("scan", ['1016  write(5</root/pl-scan/log>, "x", 1) = 1'])),
		[],
	);
});

test("any exec in scan is a violation; in commit only git rev-parse and symbolic-ref, and each exec pid counts as a child", () => {
	assert.deepEqual(kinds(verdict("scan", [GIT_EXEC])), ["exec"]);
	const sym =
		'2002  execve("/usr/bin/git", ["git", "-C", "/w", "symbolic-ref", "HEAD"], 0x7ffd /* 9 vars */) = 0';
	const commit = verdict("commit", [GIT_EXEC, sym]);
	assert.deepEqual(commit.violations, []);
	assert.equal(commit.stats.children, 2);
	const push =
		'2003  execve("/usr/bin/git", ["git", "push"], 0x7ffd /* 9 vars */) = 0';
	const sh =
		'2004  execve("/bin/sh", ["sh", "-c", "git rev-parse"], 0x7ffd /* 9 vars */) = 0';
	assert.deepEqual(kinds(verdict("commit", [push, sh])), ["exec", "exec"]);
});

test("an SQPOLL io_uring_setup is a violation; other flags and io_uring_enter are not", () => {
	const others = [
		"1094  io_uring_setup(256, {flags=IORING_SETUP_NO_SQARRAY, sq_thread_cpu=0, ...}) = 31<anon_inode:[io_uring]>",
		"1096  io_uring_setup(256, {flags=IORING_SETUP_NO_SQARRAY, sq_thread_cpu=0 <unfinished ...>",
		"1094  io_uring_enter(31<anon_inode:[io_uring]>, 1, 0, 0, NULL, 8) = 1",
	];
	assert.deepEqual(kinds(verdict("scan", others)), []);
	const sqpoll =
		"1097  io_uring_setup(256, {flags=IORING_SETUP_SQPOLL, sq_thread_cpu=0, ...}) = 32<anon_inode:[io_uring]>";
	assert.deepEqual(kinds(verdict("scan", [sqpoll])), ["io_uring"]);
});

test("an empty trace, or one with no API write or no open under mustOpen, did not watch the phase", () => {
	assert.deepEqual(kinds(straceVerdict("", input("scan"))), ["empty"]);
	assert.deepEqual(kinds(straceVerdict(OPEN_HOME, input("scan"))), ["empty"]);
	assert.deepEqual(kinds(straceVerdict(API_WRITE, input("commit"))), ["empty"]);
});

test("fdTagAt gives the nth top-level argument's tag; -> and commas inside quotes, [] and {} do not split", () => {
	const args =
		"9</a/f>, NULL, 12<UDP:[10.0.0.4:5->192.0.2.1:9]>, NULL, 4096, 0";
	assert.equal(fdTagAt(args, 2), "UDP:[10.0.0.4:5->192.0.2.1:9]");
	assert.equal(fdTagAt(args, 0), "/a/f");
	assert.equal(fdTagAt(args, 1), null);
	assert.equal(fdTagAt(args, 6), null);
	const nested = '"a,b", [1, 2], {x=1, y=2}, 7<TCP:[127.0.0.1:1->127.0.0.1:2]>';
	assert.equal(fdTagAt(nested, 3), "TCP:[127.0.0.1:1->127.0.0.1:2]");
	assert.equal(fdTagAt(nested, 0), null);
});

test("splice, copy_file_range, tee and sendfile into a non-loopback socket are send violations named by their destination", () => {
	const sends = (/** @type {string} */ line) =>
		verdict("scan", [line]).violations.filter((x) => x.kind === "send");
	const udp = "UDP:[10.0.0.4:5->192.0.2.1:9]";
	const tcp = "TCP:[10.0.0.4:5->192.0.2.1:9]";
	assert.deepEqual(
		sends(`1  splice(9</h/f>, NULL, 12<${udp}>, NULL, 4096, 0) = 4096`),
		[{ kind: "send", detail: `1 splice on ${udp}` }],
	);
	assert.deepEqual(sends(`1  tee(7<pipe:[1]>, 12<${udp}>, 10, 0) = 10`), [
		{ kind: "send", detail: `1 tee on ${udp}` },
	]);
	assert.deepEqual(
		sends(`1  copy_file_range(9</h/f>, NULL, 12<${tcp}>, NULL, 10, 0) = 10`),
		[{ kind: "send", detail: `1 copy_file_range on ${tcp}` }],
	);
	assert.deepEqual(sends(`1  sendfile(12<${udp}>, 9</h/f>, NULL, 10) = 10`), [
		{ kind: "send", detail: `1 sendfile on ${udp}` },
	]);
});

test("a splice reading from a socket into a file is not a send violation", () => {
	const v = verdict("scan", [
		"1  splice(12<TCP:[10.0.0.4:5->192.0.2.1:9]>, NULL, 9</h/f>, NULL, 4096, 0) = 4096",
	]);
	assert.deepEqual(kinds(v), []);
});

const SPLICE_ARGS =
	"7</tmp/pl-doctor-1/fifo[\\76, x>, NULL, 12<TCP:[10.0.0.4:5->192.0.2.1:9]>, NULL, 4096, 0";
const ODD_NAME_ARGS = '3</tmp/tmp.F/x[\\76]\\74,\\"a b|>, "", 262144';

test("a path annotation with an escaped > and a comma stays one argument, and a later socket tag keeps its ->", () => {
	assert.equal(splitArgs(SPLICE_ARGS).length, 6);
	assert.equal(fdTagAt(SPLICE_ARGS, 0), "/tmp/pl-doctor-1/fifo[>, x");
	assert.equal(fdTagAt(SPLICE_ARGS, 2), "TCP:[10.0.0.4:5->192.0.2.1:9]");
});

test('a path with brackets, escaped < > and ", a comma and a space comes back unescaped', () => {
	assert.equal(splitArgs(ODD_NAME_ARGS).length, 3);
	assert.equal(fdTagAt(ODD_NAME_ARGS, 0), '/tmp/tmp.F/x[>]<,"a b|');
});

test("a path ending in - ends at its first >", () => {
	assert.equal(fdTagAt('5</tmp/a->, "x", 1', 0), "/tmp/a-");
});

test("an AT_FDCWD annotation gives its path, and an argument without one gives null", () => {
	const args = 'AT_FDCWD</root/p>, "/tmp/x", O_RDONLY';
	assert.equal(fdTagAt(args, 0), "/root/p");
	assert.equal(fdTagAt(args, 1), null);
});

test("splice from a fifo whose name holds an escaped > to a TCP socket is a send violation on that socket", () => {
	const v = verdict("scan", [
		"1  splice(7</h/fifo[\\76>, NULL, 12<TCP:[10.0.0.4:5->192.0.2.1:9]>, NULL, 4096, 0) = 4096",
	]);
	assert.deepEqual(
		v.violations.filter((x) => x.kind === "send").map((x) => x.detail),
		["1 splice on TCP:[10.0.0.4:5->192.0.2.1:9]"],
	);
});

test("openat relative to a dir whose name holds an escaped > resolves to the unescaped path", () => {
	const v = verdict("scan", ['1  openat(5</h/d[\\76x>, "f", O_RDONLY) = 6']);
	assert.deepEqual(
		v.violations.filter((x) => x.kind === "open").map((x) => x.detail),
		["1 openat /h/d[>x/f"],
	);
});
