# The message line

**Messages wait in one line.** A message sent to a working or stopped thread is stored in that thread's line, whoever sent it, and goes in the order stored; Send now takes one ahead of the rest. A Stop, or a failure only the person can clear, holds the line until a person presses Continue; what they send now goes past it. A Stop names the message it was pressed for, which a run taken up again keeps, so one that arrives as the next message starts stops nothing. The line has no length limit. A prompt that went out is never sent again by itself, except by a retry or a resume that the conversation shows ([faults](faults.md)).

**Every message says who sent it.** Only the sending code sets its typed origin. A header line tells the agent when the sender isn't the user; a lone or scheduled slash command runs bare; a batched one goes as headed text.
