// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a long command is, in one line, and its first and last lines, read from its own text alone. */
import { estimateLines } from "@/lib/estimate-lines";

/** A command of more lines than this, on the width it is drawn at, is cut in the middle. */
const WHOLE_LINES = 6;
const HEAD_LINES = 3;
const TAIL_LINES = 2;

interface Script {
	name: string;
	/** The name its colours are picked by. */
	file: string;
}

const PYTHON: Script = { name: "Python script", file: "command.py" };
const NODE: Script = { name: "JavaScript script", file: "command.js" };
const SHELL: Script = { name: "shell script", file: "command.sh" };
const SCRIPTS: Record<string, Script> = {
	python: PYTHON,
	python3: PYTHON,
	py: PYTHON,
	node: NODE,
	bun: NODE,
	deno: NODE,
	ruby: { name: "Ruby script", file: "command.rb" },
	perl: { name: "Perl script", file: "command.pl" },
	php: { name: "PHP script", file: "command.php" },
	bash: SHELL,
	sh: SHELL,
	psql: { name: "SQL script", file: "command.sql" },
	sqlite3: { name: "SQL script", file: "command.sql" },
};
const NAMES = Object.keys(SCRIPTS).join("|");

/** How many lines a command is written in. */
export const lineCount = (text: string) => text.trim().split(/\r?\n/).length;

/** The script a command hands to an interpreter, when that is all the command does. */
function scriptOf(command: string): { script: Script; lines: number } | null {
	const heredoc = new RegExp(
		`^(${NAMES})\\b[^\\n|;&]*<<-?\\s*(['"]?)([\\w-]+)\\2[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n\\t*\\3\\s*$`,
	).exec(command);
	const quoted = new RegExp(
		`^(${NAMES})\\s+(?:-c|-e|--eval)\\s+(['"])([\\s\\S]*)\\2\\s*$`,
	).exec(command);
	const piped = new RegExp(
		`^@(['"])\\r?\\n([\\s\\S]*?)\\r?\\n\\1@\\s*\\|\\s*(${NAMES})\\b[^\\n|;&]*$`,
	).exec(command);
	const [name, body] = heredoc
		? [heredoc[1], heredoc[4]]
		: quoted && !(quoted[3] ?? "").includes(quoted[2] ?? "")
			? [quoted[1], quoted[3]]
			: piped
				? [piped[3], piped[2]]
				: [];
	const script = name ? SCRIPTS[name] : undefined;
	return script && body ? { script, lines: lineCount(body) } : null;
}

/** "Runs a 140-line Python script"; null when the command is short enough to say it itself. */
export function commandSummary(command: string): string | null {
	const text = command.trim();
	if (lineCount(text) <= WHOLE_LINES) return null;
	const found = scriptOf(text);
	const { script, lines } = found ?? { script: SHELL, lines: lineCount(text) };
	return `Runs ${/^(8|11|18)$/.test(String(lines)) ? "an" : "a"} ${lines}-line ${script.name}`;
}

/** The file a command reads as, for its colours. */
export const commandFile = (command: string) =>
	(scriptOf(command.trim())?.script ?? SHELL).file;

/** The first and last of a long command, for a line of `wide` characters; null when it fits whole. */
export function commandEnds(
	command: string,
	wide: number,
): { head: string; tail: string } | null {
	const text = command.trim();
	if (estimateLines(text, wide) <= WHOLE_LINES) return null;
	const lines = text.split(/\r?\n/);
	const from = (part: string, n: number) =>
		part.length > n * wide ? `${part.slice(0, n * wide)}…` : part;
	const to = (part: string, n: number) =>
		part.length > n * wide ? `…${part.slice(-n * wide)}` : part;
	if (lines.length === 1)
		return { head: from(text, HEAD_LINES), tail: to(text, TAIL_LINES) };
	const head = lines.length > HEAD_LINES + TAIL_LINES ? HEAD_LINES : 1;
	return {
		head: from(lines.slice(0, head).join("\n"), HEAD_LINES),
		tail: to(lines.slice(-TAIL_LINES).join("\n"), TAIL_LINES),
	};
}
