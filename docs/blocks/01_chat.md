# Block 1: chat

A block is a slice of the product worked on at one time. This one is one thread. A person sends a message, watches the agent reply and work, approves or declines what it asks, stops it, and continues later. This page outranks existing code, tests and docs/internals for everything it covers.

Agents in this block: all seven supported agents.

## What a person sees and can do
1. A thread needs no project. It works in its own kept folder.
2. After sending, something visible happens at once: a "Thinking" row until the first text or step.
3. Reply text and thinking appear while the agent writes, a paragraph at a time. Tool steps appear in order as they happen.
4. While the agent works, the thread shows one "working" mark.
5. A finished turn folds to one line (time worked, files edited). Clicking opens it.
6. An error shows once, with its cause and what to do next. The thread never stays "working" after a failure.
7. A permission ask shows a card with Approve and Decline. It stays until answered and survives reload. It appears even when the person has scrolled up.
8. Only the card declines an ask. A message typed while an ask is open waits in the line.
9. Permission level is one of four and can change between turns. The default is Full access.
10. "Always allow" covers one exact command in one project.
11. Stop ends the current turn and only that turn. Partial text is kept.
12. A message sent while the agent works waits in one line, in order. "Send now" is deliberate and interrupts.
13. After Stop or a failed run the line holds until the person continues.
14. A sent message is never sent twice on its own.
15. A later message continues the same agent session.
16. Closing or killing the app loses no message. Reopening shows the full history, identical to what was shown live.
17. A turn cut by a restart resumes by itself: PrismaLens adds a visible message that continues the turn. If restarts keep cutting the same turn, it stops trying and shows "didn't finish" with Continue.
18. Reload or reconnect drops nothing and duplicates nothing.
19. The message box never changes size or steals focus.
20. There are no caps on turns, messages or time.
21. An agent that is not installed cannot be chosen. An agent that is not signed in shows a sign-in prompt, and the message is kept. An agent that fails to start shows one error row with the cause, and the message is kept.
22. A turn cut by a usage limit shows the limit and when it resets. The thread does not stay "working".
23. A change of agent or model in a thread is shown as a line divider in the conversation, not as a boxed element.

## Not in this block
Sub-agents. Switching agent or model in the middle of a thread, and handoff. Schedules and wakes. Messages from other threads, apps or pull request watches. Projects, worktrees and git. The pl_* tools. The Auto reviewer. Anything PrismaLens sends by itself after a usage limit resets (that is the message line block). Edit and rewind. Side questions. Thread groups. The coordinator thread. Phone layout and pairing.

Code for these exists and some of it sits in the turn path. Leave it working as it is. Do not extend it, and do not let it shape the behaviour above.

## Done
The owner works in PrismaLens for a day in place of the app they use today, without going back to it for chat.
