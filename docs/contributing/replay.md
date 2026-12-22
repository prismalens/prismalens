# Replaying threads

Plays recorded conversations back as live threads, through the fake agent, so you can watch the UI while a run streams. Everything stays in the sim's folder.

```bash
pnpm sim up --mode built                  # first: it empties the sim's folder
pnpm sim import                           # the invented fixture; add --source <thread database> for your own
                                          #   with --latest 30 (default), --threads <id>,<id> or --all
pnpm sim replay list                      # recordings, and where each replay is
pnpm sim replay <recording>...            # play them side by side; no name plays the fixture
    --speed 4                             #   1 is real time, 0 is at once
    --real-gaps                           #   keep pauses over 2 s (--max-gap <ms> sets another cap)
    --copies 5                            #   the same thread five times
    --state ask                           #   hold at the first tools, output, subagent, ask, question, failed or stopped
    --at 3:40                             #   hold in turn 3 after 40 frames
pnpm sim replay pause | play | step | speed 8 | jump 5:0
pnpm sim replay check                     # stored events against the recording, once played to the end
pnpm sim restart                          # break the connection midway, then: pnpm sim replay play
```

- **Controls act on the latest `replay`.** Earlier ones that hold still stay as they are. `replay` lets the sim run 100 threads at once.
- **Imported threads are finished ones.** The import reads the source database without writing to it, and refuses to write to your own PrismaLens home.
- **Order is the same every time.** A request holds back what follows until it is answered; the replay gives the recorded answer and presses Stop where the person did.
- **What differs from the source:** replays run as Claude Code at supervised access, messages are cut at 4,000 characters and tool output at 16,000, a message sent into a running turn starts the next one, and the import prints what it left out. After a restart `check` differs by the app's own restart message, and a second restart within two minutes ends the replay: the app takes it for a crash loop.
- **Real conversations stay on your machine.** Never commit a recording. `scripts/sim/transcripts/fixture.mjs` is invented; extend it by inventing more.
