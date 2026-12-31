// Flagged: a rename or delete imported from Node. Allowed: other fs names, and the held-files module.
import { readFileSync, renameSync } from "node:fs";
import { rm as remove } from "node:fs/promises";
import { unlinkSync } from "fs";
import { rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { rename } from "prismalens/host/config/held-files";

export { existsSync, readFileSync, remove, rename, renameSync, rmdir, unlinkSync };
