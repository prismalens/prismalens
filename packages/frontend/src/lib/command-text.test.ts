// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { refusalReason, refusalSentence } from "./refusal-sentence";
import {
	commandGist,
	commandText,
	harnessWords,
	shortPath,
} from "./command-text";

describe("commandText", () => {
	it("shows a source with no arguments as written", () => {
		expect(commandText("annotations.summary")).toBe("annotations.summary");
	});
});

describe("refusals", () => {
	it("keeps a stored legacy refusal's reason and drops its detail (#673 w21)", () => {
		const why = refusalReason(
			"Refused by PrismaLens's read-only policy: reaches a host outside the brief: https://example.com.",
		);
		expect(why).toBe("reaches a host outside the brief");
		expect(refusalSentence(why ?? "")).toBe("Not run: it reaches a host outside the brief.");
	});
	it("reads a plain tool result, the agent's own refusal included, as no PrismaLens refusal", () => {
		expect(refusalReason("ls: no such file")).toBeNull();
		expect(refusalReason("User refused permission to run tool")).toBeNull();
	});
	it("reads a call's source as the command or path that ran", () => {
		expect(
			commandText('bash({"command":"git show e87ad72","cwd":"/w/r/repo"})', "/w/r/repo"),
		).toBe("git show e87ad72");
		expect(commandText('read({"path":"/w/r/repo/api/b.py"})', "/w/r/repo")).toBe(
			"read repo/api/b.py",
		);
		expect(commandText('`curl -s https://x.example`({"command":"curl -s https://x.example"})')).toBe(
			"curl -s https://x.example",
		);
		expect(commandText("git log")).toBe("git log");
	});

	it("reads a command that spans lines without its call input (#673 w8-11)", () => {
		// Walk 8, Run 2 step 8: the source is `name(args)` and the name holds newlines.
		const cmd =
			"for q in 'sum(rate(x{job=\"api\"}[5m]))'; do curl -sG 'http://localhost:9090/api/v1/query_range' --data-urlencode \"query=$q\" | python3 -I -c 'import json,sys\nd=json.load(sys.stdin)\nprint(d)'; done";
		const source = `${cmd}(${JSON.stringify({ command: cmd, description: "Trend /v1/books rate" })})`;
		expect(commandText(source)).toBe(cmd);
		const jq = "jq 'map({a: .b})' x.json\necho done";
		expect(commandText(`${jq}(${JSON.stringify({ command: jq })})`)).toBe(jq);
	});

	it("formats file operations and terminal calls into plain commands (#673)", () => {
		expect(
			commandText('Write /tmp/x({"file_path":"/tmp/x","content":"hi"})'),
		).toBe("write /tmp/x");
		expect(
			commandText(
				'Edit({"file_path":"/a.ts","old_string":"a","new_string":"b"})',
			),
		).toBe("edit /a.ts");
		expect(commandText('Read({"path":"/b.ts"})')).toBe("read /b.ts");
		expect(commandText('terminal({"command":"cat x"})')).toBe("cat x");
	});

});

describe("commandGist: a script fed on the line", () => {
	it.each([
		["python3 - <<'PY'\nprint(1)\nPY", "python3 script"],
		["cat <<-EOF | sh\nls\nEOF", "cat script"],
		['cat <<< "x"', 'cat <<< "x"'],
		["echo $((1<<2))", "echo $((1<<2))"],
	])("%j says %j", (command, gist) => {
		expect(commandGist(command)).toBe(gist);
	});

	it("reads a line of 200,000 spaces in under a second", () => {
		const line = `echo${" ".repeat(200_000)}x`;
		const from = performance.now();
		expect(commandGist(line)).toBe(line);
		expect(performance.now() - from).toBeLessThan(1000);
	});
});

describe("run words", () => {
	it("keeps the agent's own error verbatim", () => {
		expect(
			harnessWords(
				"harness exited early (code=1 signal=null): Not logged in. Run claude /login",
			),
		).toBe("Not logged in. Run claude /login");
		expect(harnessWords("API Error: 529")).toBe("API Error: 529");
	});
	it("reads a path inside the run's copy as repo/", () => {
		expect(shortPath("/w/runs/1/repo/api/p.py", "/w/runs/1/repo")).toBe("repo/api/p.py");
	});
});
