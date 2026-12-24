// Flagged: a bare name, alone or on either side of a `?:`. Allowed: full paths, and names that are not the program.
import { spawn } from "node:child_process";
declare const flag: boolean;
declare const known: (name: string) => string | null;
declare const run: (options: object) => void;
export const a = spawn("git", []);
export const b = spawn(flag ? "git" : "/usr/bin/git", []);
export const c = spawn(flag ? "/usr/bin/git" : "git", []);
export const d = spawn(flag ? (known("git") ?? "/usr/bin/git") : "git", []);
export const e = spawn(flag ? "/usr/bin/git" : "/opt/git", []);
export const f = spawn("/usr/bin/git", [flag ? "a" : "git"]);
export const g = spawn(known("git") ?? "/usr/bin/git", []);
run({ mode: "fast" });
