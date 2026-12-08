# Agent matrix rows

Each matrix row is one file here: the fixtures that script the model, the outcome PrismaLens must reach (`report`, `fault`, `error`, `exited`, `cancelled`, `cancelled-orphaned`), and any agent that legitimately differs, with its reason. A row passes on what the engine observed (its events, the files and processes the run left), never on model text.

To turn a user's failed run into a row, read its `transcript.jsonl` and write the model's steps (a tool call, a refusal, an HTTP status) as fixtures in your own words. `[row:<name>]` is the marker the matrix puts in the row's prompt; `$shell`, `$command`, `$incident_get` and `$report` stand for the agent's shell tool, its argument, the gateway tool and a valid report; every other key is aimock's. Then run it per agent with `--only matrix --rows <name> --journal`. Never commit an agent's request body (system prompt, tool descriptions): `scenario-fixtures.test.ts` fails on a request key or an overlong string.
