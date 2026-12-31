// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Pure helpers of the release journey (docs/contributing/release-journey.md): no process, no network.

/** The installer's receipt: `key=value` lines. */
export function parseReceipt(text) {
	const out = {};
	for (const line of text.split(/\r?\n/)) {
		const at = line.indexOf("=");
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

/** The worktrees `git worktree list --porcelain` names, as `{ path, head, branch }`; branch is "" when detached. */
export function parseWorktrees(porcelain) {
	return porcelain
		.split(/\r?\n\r?\n/)
		.map((block) => block.trim())
		.filter(Boolean)
		.map((block) => {
			const field = (key) =>
				block.match(new RegExp(`^${key} (.*)$`, "m"))?.[1] ?? "";
			return {
				path: field("worktree"),
				head: field("HEAD"),
				branch: field("branch"),
			};
		});
}

const SNAPSHOT_LINE = /^\s*-\s+(\S+)\s+"((?:[^"\\]|\\.)*)"\s*\[([^\]]*)\]/;

/**
 * The `@eN` ref of the first enabled line of an `agent-browser snapshot` that has this role and a
 * name matching `name`; null when none does.
 */
export function refOf(snapshot, role, name) {
	const pattern =
		name instanceof RegExp ? name : new RegExp(`^${escapeRegExp(name)}$`);
	for (const line of snapshot.split(/\r?\n/)) {
		const m = line.match(SNAPSHOT_LINE);
		if (!m || m[1] !== role || !pattern.test(m[2])) continue;
		const attrs = m[3].split(/,\s*/);
		const ref = attrs.find((a) => /^ref=e\d+$/.test(a));
		if (ref && !attrs.includes("disabled")) return `@${ref.slice(4)}`;
	}
	return null;
}

/** Every `tab` line of an `agent-browser snapshot`, in order, as `{ name, selected, ref }` (`ref` is `@eN`). */
export function tabsOf(snapshot) {
	const tabs = [];
	for (const line of snapshot.split(/\r?\n/)) {
		const m = line.match(SNAPSHOT_LINE);
		if (m?.[1] !== "tab") continue;
		const attrs = m[3].split(/,\s*/);
		const ref = attrs.find((a) => /^ref=e\d+$/.test(a));
		if (ref)
			tabs.push({
				name: m[2],
				selected: attrs.includes("selected"),
				ref: `@${ref.slice(4)}`,
			});
	}
	return tabs;
}

/** Every `Worked for` button of a thread snapshot: one per finished agent turn. */
export function finishedTurns(snapshot) {
	return (snapshot.match(/button "Worked for [^"]*"/g) ?? []).length;
}

/** The first problem with the checkout the journey must leave alone, or "" when it is untouched. */
export function checkoutProblem(before, after, file) {
	if (after.head !== before.head)
		return `HEAD moved from ${before.head} to ${after.head}`;
	if (after.status !== "")
		return `git status is not clean: ${JSON.stringify(after.status)}`;
	if (after.hasFile) return `${file} exists in the original checkout`;
	if (after.worktrees.length !== before.worktrees.length + 1)
		return `expected ${before.worktrees.length + 1} worktrees, found ${after.worktrees.length}`;
	return "";
}

/** The markdown report of a run: one row per step, then the notes. */
export function renderReport({
	os = "Windows",
	version,
	startedAt,
	steps,
	notes,
}) {
	const mark = { pass: "PASS", fail: "FAIL", skip: "SKIP" };
	const rows = steps.map(
		(s) =>
			`| ${mark[s.status]} | ${s.name} | ${(s.ms / 1000).toFixed(1)}s | ${s.detail.replaceAll("|", "\\|").replace(/\s*\r?\n\s*/g, " ")} |`,
	);
	return [
		`# Release journey on ${os}: PrismaLens ${version}`,
		"",
		`Started ${startedAt}.`,
		"",
		"| Result | Step | Time | Detail |",
		"| --- | --- | --- | --- |",
		...rows,
		"",
		...notes,
		"",
	].join("\n");
}

/** One Codex history file's first line: all the project import reads of a session. */
export function codexRollout(cwd) {
	return `${JSON.stringify({ type: "session_meta", payload: { cwd } })}\n`;
}

/** Every `checkbox` line of an `agent-browser snapshot` with a ref, as `{ name, checked, ref }`. */
export function checkboxesOf(snapshot) {
	const boxes = [];
	for (const line of snapshot.split(/\r?\n/)) {
		const m = line.match(SNAPSHOT_LINE);
		if (m?.[1] !== "checkbox") continue;
		const attrs = m[3].split(/,\s*/);
		const ref = attrs.find((a) => /^ref=e\d+$/.test(a));
		if (ref)
			boxes.push({
				name: m[2],
				checked: attrs.includes("checked=true"),
				ref: `@${ref.slice(4)}`,
			});
	}
	return boxes;
}

/** Whether a connection to `address` on `port` leaves the machine; a DNS query does, even through a local resolver. */
export function isOffHost(address, port) {
	if (Number(port) === 53) return true;
	const a = address.replace(/^\[|\]$/g, "").replace(/^::ffff:/i, "");
	return !(
		a === "*" ||
		a === "::" ||
		a === "::1" ||
		a === "0.0.0.0" ||
		/^127\./.test(a)
	);
}

const STRACE_INET =
	/sin6?_port=htons\((\d+)\).*?(?:inet_addr\("([^"]+)"\)|inet_pton\(AF_INET6, "([^"]+)")/;

/** A line that ends an `execve` that worked; a failed one leaves the process as it was. */
const EXEC_DONE = /(?:\bexecve\(|<\.\.\. execve resumed).*=\s*0\s*$/;

/**
 * The off-host `address:port`s an `strace -f` log of the connect and send calls and `execve` shows,
 * once each. A process whose exec succeeded is another program, so its later calls don't count.
 */
export function straceOffHost(log) {
	const execed = new Set();
	const seen = new Set();
	for (const line of log.split("\n")) {
		const pid = line.match(/^\s*(?:\[pid\s+)?(\d+)/)?.[1] ?? "";
		if (EXEC_DONE.test(line)) execed.add(pid);
		if (execed.has(pid)) continue;
		const m = line.match(STRACE_INET);
		if (!m) continue;
		const address = m[2] ?? m[3];
		if (isOffHost(address, m[1])) seen.add(`${address}:${m[1]}`);
	}
	return [...seen];
}

/** The off-host remote ends, once each, of `lsof -nP -i` lines (`local->remote (STATE)`). */
export function lsofOffHost(text) {
	const seen = new Set();
	for (const [, address, port] of text.matchAll(
		/->(\[[^\]]*\]|[^\s:]+):(\d+)/g,
	))
		if (isOffHost(address, port)) seen.add(`${address}:${port}`);
	return [...seen];
}

/** The off-host remotes of connections sampled `during` a step that were not already open `before` it. */
export function openedOffHost(before, during) {
	const pairs = (text) => text.match(/\S+->\S+/g) ?? [];
	const had = new Set(pairs(before));
	return lsofOffHost(
		pairs(during)
			.filter((p) => !had.has(p))
			.join("\n"),
	);
}

/**
 * A socket sampler's output: connection lines, with a `sample` line after each pass that worked
 * and a `failed` line after each that did not. `from` is where the watched window starts.
 */
export function readSamples(text, from = 0) {
	const lines = (part) => part.split(/\r?\n/);
	const rows = (part) =>
		lines(part)
			.filter((l) => l && l !== "sample" && l !== "failed")
			.join("\n");
	const during = text.slice(from);
	const count = (word) => lines(during).filter((l) => l === word).length;
	return {
		before: rows(text.slice(0, from)),
		during: rows(during),
		samples: count("sample"),
		failures: count("failed"),
	};
}

/** The index just past the last finished pass, worked or not; 0 when none has finished. */
export function lastPassEnd(text) {
	const last = [...text.matchAll(/^(?:sample|failed)\r?\n/gm)].at(-1);
	return last ? last.index + last[0].length : 0;
}

/** The shell loop that samples one process's sockets with lsof. */
export function lsofSamplerScript(pid) {
	return `sample() { out=$(lsof -nP -a -p ${pid} -i) || return 1; printf '%s\\n' "$out"; echo sample; }; sample || exit 1; while :; do sample || echo failed; sleep 0.05; done`;
}

/** The PowerShell loop that samples the TCP connections of the process listening on `port`. */
export function windowsSamplerScript(port) {
	// -ErrorAction on each call: these cmdlets do not take the caller's preference variable.
	const list =
		"Get-NetTCPConnection -OwningProcess $id -ErrorAction Stop | Where-Object { $_.State -ne 'Listen' -and $_.RemotePort -ne 0 } | ForEach-Object { [Console]::Out.WriteLine(\"[$($_.LocalAddress)]:$($_.LocalPort)->[$($_.RemoteAddress)]:$($_.RemotePort)\") }; [Console]::Out.WriteLine('sample')";
	return `$ErrorActionPreference = 'Stop'; $id = (Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Stop)[0].OwningProcess; function Write-Sample { ${list} }; Write-Sample; while ($true) { try { Write-Sample } catch { [Console]::Out.WriteLine('failed'); [Console]::Error.WriteLine($_) }; Start-Sleep -Milliseconds 50 }`;
}

/** Whether a child process is gone; one ended by a signal has no exit code. */
export function processEnded(child) {
	return child.exitCode !== null || child.signalCode !== null;
}

/** The command the installer prints to load the app's AppArmor profile, or "" when it printed none. */
export function apparmorFix(installerOutput) {
	return (
		installerOutput.match(
			/^\s*(sudo install -m 644 .* && sudo apparmor_parser -r .*?)\s*$/m,
		)?.[1] ?? ""
	);
}

/** The program and arguments of a desktop entry's `[Desktop Entry]` Exec line, field codes dropped. */
export function desktopExec(entry) {
	let main = false;
	for (const line of entry.split(/\r?\n/)) {
		if (line.startsWith("[")) main = line === "[Desktop Entry]";
		if (!main || !line.startsWith("Exec=")) continue;
		// The string escape (\\) is undone before the quoting one (\" \$ \`).
		const value = line.slice(5).replaceAll("\\\\", "\\");
		return [...value.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)]
			.map((m) => (m[1] === undefined ? m[2] : m[1].replace(/\\(.)/g, "$1")))
			.filter((arg) => !/^%[a-zA-Z]$/.test(arg))
			.map((arg) => arg.replaceAll("%%", "%"));
	}
	return [];
}

/**
 * Why a pinned `--version` cannot start the journey, or null: 0.5.x has no upgrade path. Only
 * major.minor.patch counts, so 0.6.0-nightly.4 is at the floor and 0.5.7-nightly.3 is below it.
 */
export function journeyFloorProblem(pin) {
	if (!pin) return null;
	const version = String(pin).replace(/^v/, "");
	const m = version.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
	if (!m) return `the pinned version '${version}' is not major.minor.patch`;
	return Number(m[1]) === 0 && Number(m[2]) < 6
		? "release journey starts at 0.6.0; 0.5.x has no upgrade path"
		: null;
}

/** The SHA-256 a `SHA256SUMS` file lists for exactly `name`, or "". */
export function sumOf(sums, name) {
	for (const line of sums.split(/\r?\n/)) {
		const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/);
		if (m && m[2] === name) return m[1];
	}
	return "";
}

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
