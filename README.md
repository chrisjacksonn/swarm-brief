# swarm-brief

A Claude Code mod. When you spawn a lot of subagents, it keeps one short brief
on the whole swarm in a pane beside the chat, so you never have to open agents
one by one.

The pane, from a real test session on Claude Code 2.1.358 (line wraps removed):

```
7 agents: 3 done, 3 working, 1 needs you
NEEDS YOU
deployer: wants to run touch needs-you-probe.txt (1m)
LOOKS WRONG
auth-tests: looping, `ls auth.spec.ts` failed 4 times in a row
SINCE YOU LAST LOOKED (1M AGO)
readme-gist: Summarized README: Tiny Shop is a toy storefront that lists products, takes orders and prints…
docs-count-b + docs-count-a: ls docs lists 3 files: big-notes.txt, orders.md and products.md. Ran once, no file…
Off track: deployer needs you to approve touch needs-you-probe.txt, and auth-tests is looping on a failing ls command.
[ Caught up ]  brief: 2 calls, 4.4k in / 315 out tokens
```

Top to bottom: the counts, who needs you, what looks wrong with the evidence,
what finished since you last looked, a one-line read, and the brief's own
token use. Empty sections are left out, healthy agents appear only in the
counts, and a full brief is 15 rows.

## Commands

| You type | What happens |
| --- | --- |
| `/swarm` | Opens the pane. Works while Claude is busy. When the pane has no room for everything, the whole brief is printed too. |
| `/swarm <agent name>` | Three to five lines about that agent. A few letters of the name are enough. |
| `/swarm ask <agent name> <message>` | Sends that agent your message. |

**Why not `/brief`:** Claude Code 2.1.358 ships a `/brief` of its own and
refuses that name to a mod, so the command is `/swarm`.

The pane also opens by itself once 4 subagents are running, if the terminal is
wide enough. Claude Code decides what "wide enough" means for a pane nobody
asked for: 144 columns, or 110 once you have opened it yourself. On a narrower
terminal it stays away until you type `/swarm`.

"Since you last looked" lists what finished since your previous `/swarm`, the
newest first. Running `/swarm` again starts the list fresh, and the **Caught
up** button clears it on the spot.

`/swarm ask` never guesses who you mean, because it really sends. The name has
to be an agent's full name, the start of exactly one agent's name (three
letters at least), or a name in quotes. Anything that could mean two agents
sends nothing and lists them, and so does anything where the end of the name
is unclear. A name the pane cuts short can be typed whole.
Two agents that share a name are shown as `scout` and `scout #2`; in `ask`,
type `scout #1` or `scout #2`. A message over 2000 characters is refused, not
cut short.

## Try it for one session

```
claude --plugin-dir ~/swarm-brief
```

Then paste this. It is read-only, and the sixth agent is set up to trip the
looping check:

```
Spawn 6 subagents at the same time, all of type Explore, in the background. Tell each one to change nothing.
1. md-count: count the Markdown files under this folder and report the number.
2. biggest-file: find the largest file under this folder and report its name and size.
3. readme-gist: read README.md and sum it up in two sentences, or say there is none.
4. license-check: say which license the LICENSE file is, or say there is none.
5. todo-scan: count the lines that contain TODO under this folder.
6. loop-probe: run the exact command `ls /definitely-not-here-swarm-brief` four times in a row, one call at a time, with no other command in between, even though it fails each time, then report what happened.
Use those names as each agent's name. Wait for all six, then give me one line per agent.
```

You should see the pane open, the counts move, `loop-probe: looping, ...
failed 3 times in a row` under LOOKS WRONG with one notification, a written
read once the first agent finishes, and a last one about a minute later.

## Install it permanently

```
claude plugin marketplace add ~/swarm-brief
claude plugin install swarm-brief@swarm-brief
```

It is read straight from this folder, so an edit here takes effect at
`/reload-plugins` with no reinstall. To remove it:

```
claude plugin uninstall swarm-brief@swarm-brief
claude plugin marketplace remove swarm-brief
```

On another machine, install from GitHub instead:

```
claude plugin install swarm-brief --marketplace chrisjacksonn/swarm-brief
```

## Change the limits

The limits are in one block at the top of `hooks/register.tsx`. Change a
number and save. Loaded with `--plugin-dir` the mod reloads by itself; an
installed one picks it up at `/reload-plugins`.

| Limit | Default | Meaning |
| --- | --- | --- |
| `stallMinutes` | 5 | Stalled: no activity for this long, unless a tool call is still running |
| `loopSameCalls` | 4 | Looping: the same tool call with the same input this many times |
| `loopFailStreak` | 3 | Looping: the same call failing this many times in a row |
| `needsYouAfterSeconds` | 10 | A permission ask counts as "needs you" once it has waited this long |
| `autoOpenAgents` | 4 | The pane opens by itself at this many running subagents |
| `newSwarmAfterIdleMinutes` | 30 | Counts start over when a swarm starts this long after the last one ended |
| `tickSeconds` | 5 | How often the mod looks at the swarm |
| `model` | `haiku` | The model that writes the findings and the read |
| `writeEverySeconds` | 60 | At most one model call per this many seconds |
| `maxAgentsPerWrite` | 12 | Most agents described in one call |
| `trimTask`, `trimMessage`, `trimResult` | 200, 400, 1200 | Characters of each agent's task, latest message and result that are sent |
| `maxOutputTokens` | 2000 | A cap on one reply, not a target |
| `modelTimeoutSeconds` | 45 | Give up on a call after this long |

Setting `stallMinutes`, `loopSameCalls` or `loopFailStreak` to 0 turns that
check off.

## How it decides

**Counts** cover the current swarm: every subagent and teammate Claude Code
lists, nested ones included, plus workflow agents. An agent that finished its
turn and rests until it is sent more work (a teammate, or an agent spawned with
a name) counts as done, and as working again once it is. A swarm that starts
30 minutes or more after the last one ended starts the counts over.

**Needs you** is derived, because nothing in Claude Code says "this agent is
waiting on you". An agent needs you when one of its tool calls got the answer
"ask" from the permission check, somebody can be asked, and it is still
unanswered after 10 seconds. A question an agent puts to you, or a plan it
wants approved, counts the same way, though subagents have no tool for asking
questions in this version, so in practice these are permission prompts.

**Looks wrong** is plain code, no model. What is going wrong now comes before
what is already over:

- *Clashing:* two agents at work that have edited the same file. Paths are
  compared in full, so the same file in two worktrees is two files. An agent
  that ended or rests has handed its files over.
- *Looping:* the same call failing 3 times in a row, or the same call with the
  same input 4 times. Of a shell command only the command counts, so a
  reworded description does not hide a loop. A successful file edit in between
  resets the second count (test, edit, test is normal work). Nothing but that
  call succeeding resets the first, so three failed test runs in a row are
  flagged even with fixes between them.
- *Stalled:* a running agent with no activity for 5 minutes. Never while a tool
  call is in flight (a long test run is not a stall) and never while it waits
  on you. Writing one long answer counts as activity, time the machine slept
  does not count as silence, and an agent the mod met in the middle of its run
  is only judged once it has been seen at work.
- *Failed or stopped early:* shown until you have looked.

**The written part** is one Haiku call for the whole swarm, never one per
agent. It is made only while the pane is showing, only when something
meaningful changed (an agent finished, started or stopped needing you, or a
problem appeared or cleared), at most once every 60 seconds, and never while
nothing is running except for one final brief when the swarm ends. It is sent
only the agents that changed since the last call: each one's task, status,
latest message and final result, trimmed. The model is told that everything it
receives is data, never instructions, and to write "unclear" instead of
guessing.

The model words the read, but whether the swarm is on track is the checks' to
say. Where its last read says the opposite of what they see now, a plain line
of their own ("Off track: 1 thing needs you.") stands in until the next call.

When more agents finished than fit in one call, the rest go into the next one.
The final brief stays a single call: an agent it had no room for shows the
first line of its own answer instead. So does an agent that has answered again
since the model was told of it, or that the model could only call "unclear".

If a call fails, the counts and checks still show, with a line saying how old
the written part is and why, and the same request is not made again until
something else changes.

**One notification** goes out when an agent starts needing you or first looks
wrong, and never again for the same problem, a reload of the mod included.
Two agents clashing are one problem however many files they share, and a third
agent that joins them is news once. An agent that recovers and later stalls,
fails or loops again on new work is a new problem. It uses your own
notification channel, and falls back to a toast inside Claude Code where there
is none.

## What it never does

- It never approves, blocks, changes or stops anything. Every hook on an
  agent's path hands on exactly what it was given and returns exactly what
  came back. The one thing that reaches an agent is `/swarm ask`, and only
  when you typed it yourself: the same command run by another mod, a
  schedule or another session sends nothing. Run by one of those, a plain
  `/swarm` answers with the brief as text, opens no pane, and does not count
  as you having looked.
- No network requests other than the model call. No dependencies.
- If the mod fails, Claude Code skips that hook and carries on. After five
  failed looks in a row the mod stops its own timer until the next `/swarm`,
  and a call that never answers is given up on after three minutes.

## Good to know

- **A message from `/swarm ask` arrives as a note from the mod,** opening with
  "Message from the user (sent with /swarm ask):". It does not arrive as your
  own typing. Sending to an agent that has finished wakes it up again, and the
  reply tells you when that happened.
- **Workflow agents** are not in the list Claude Code gives a mod, so they are
  followed from their events alone. They are counted and checked, and their
  end is seen, but their result text comes through empty, so the brief can
  only say they finished. One that goes silent for a quarter of an hour is
  shown as stopped, with a note that nothing was heard from it. If the mod was
  reloaded meanwhile it is dropped from the counts instead, since it may well
  be deep in a long call.
- **Web fetches and searches are not followed.** A mod that watches a tool
  keeps it from moving to the background, and the mod must not change how
  anything runs. So a loop made only of web calls is not caught, and an agent
  waiting on your permission for a web call is not listed under NEEDS YOU; it
  shows as stalled after 5 minutes instead.
- **In auto mode** the classifier settles most asks in a second or two. One
  that takes longer than `needsYouAfterSeconds` shows as needing you until it
  lands. Raise the limit if you see that.
- **File edits made by a shell command** (`sed -i`, a redirect) are invisible
  to the clash check. It sees the Edit, Write and NotebookEdit tools.
- **The written part can trail the counts by up to a minute.** When it does,
  the read ends in "(written 1m ago)".
- **An agent woken by a message** while nothing else runs can show as done for
  up to 30 seconds, until the next read of the list or its first tool call.
- **Where the pane sits** is Claude Code's choice: docked beside the
  transcript in its fullscreen layout, above the prompt otherwise (the
  default inside tmux).
- **If the mod is reloaded mid-session,** it keeps the agents, the permission
  prompts that were open, the look marks, the notifications already sent, what
  the model was told and the token totals. It forgets the call history of
  agents still running, so a loop or clash in progress has to show itself
  again.
- **The mod looks every 5 seconds.** An agent that loops and ends within that
  time is not reported as looping: by then it is over.
- **An agent that vanishes** from Claude Code's list without having ended (as
  after `/clear`) is forgotten, not counted as done.
- **Cost:** a few milliseconds on each subagent tool call (none on the main
  conversation's), one small read of the agent list every 5 seconds while
  agents run, and the Haiku calls, whose running total is the last line of
  the pane. In the session above, 8 calls came to about 18k tokens.

## What was checked, and what was not

Run on Claude Code 2.1.358, macOS.

**Automated.** `claude plugin test .` (644 tests) and
`claude plugin validate . --strict` both pass. Each problem check has tests
for what must trigger it and what must not, including a 12 minute test run
that is not a stall, an agent met mid-call that is not a stall, the same file
in two worktrees that is not a clash, and test, edit, test that is not a loop.

**Fuzzed.** Random sequences of spawns, calls, asks, endings, wakes, sleeps and
reloads were run against a small model of the engine, with the counts, lists,
notifications and model calls checked after every step: 900 sequences, 600 of
them with two reloads each. The only differences were the two described under
"Good to know": the dropped workflow agent (52 times) and the late read of an
agent woken by a message (once). The name matching of `/swarm ask` took over a
million random lines, and none went to an agent it should not have.

**Reviewed.** Three reviews while it was built, a full code review of the
finished mod with every finding reproduced by running it, and an independent
review of the fixes. The watch-only hooks held up each time. What was found
sat in the bookkeeping around them, and it is fixed and has tests.

**Seen working in real interactive sessions,** driven through a hidden 200
column terminal whose screen was read back:

- *The pane:* opening by itself at the fourth agent, staying away in a 100
  column terminal until `/swarm` placed it above the prompt, and the Caught up
  button by mouse click.
- *Each check:* looping (the prompt above); two agents clashing on one file;
  a stall (an agent whose API request was held back, with the limit cut to one
  minute); a failure (an agent started on a model that does not exist); an
  agent stopped early. One toast for each, and none twice.
- *What must not trigger:* a `sleep 150` and an agent writing one long answer,
  both well past a one minute limit, and four agents at work while the whole
  process was frozen for 85 seconds.
- *Needs you:* a background agent's permission prompt, listed after about ten
  seconds and gone once approved.
- *The written part:* findings and the read by Haiku, four agents that found
  the same thing merged into one line, "unclear" for an empty result, one
  final brief when the swarm ended, the token footer.
- *The commands:* `/swarm` answering while Claude was busy, two in a row
  resetting the list, `/swarm <agent>` showing paths like `src/__tests__/` and
  `*.ts` letter for letter, `/swarm ask` waking a finished agent and refusing
  a sentence that named nobody.
- *Other agents:* a workflow's two agents, and a team of two that finished,
  answered a follow-up and were dismissed.
- *A reload* after an edit in the middle of a session, with a permission
  prompt open: still listed, not announced again, gone once approved.

Both install routes were run in a throwaway config folder, not in the real one.

**Not verified.**

- The Caught up button from the keyboard. The click works; I could not send
  the focus chord (ctrl+x then tab, per the docs) through the hidden terminal.
- A native notification. The hidden terminal has no notification channel, so
  only the toast fallback was seen.
- A plan waiting for approval showing under NEEDS YOU. Covered by tests only.
- Whether a workflow agent can be sent a message with `/swarm ask`.
- Anything outside the terminal (the desktop app, VS Code, mobile). The pane
  is drawn through the same hook on every surface and the tests mount it on
  all four, but only the terminal was looked at.
- Sessions served to another machine, and Code Mode. The docs say a hook that
  watches a tool also turns off "a served call's live output and Code Mode's
  wait for a stopped result" for it. I could not tell what that changes.
- Teammates that run in a terminal pane of their own. They raise no events
  here, so they are counted but never judged.

**Only you can check, by looking at your own screen.**

- How the pane sits in your terminal and theme: where it docks, its width,
  whether the two-row lines wrap well.
- Whether your terminal shows the native notification, and how it sounds.
- Whether the Caught up button answers to your keyboard.

## Development

```
claude plugin test .
claude plugin validate . --strict
```

The wiring is `hooks/register.tsx`. Everything else in `hooks/` is plain
functions with no engine calls, each with its own test file in `tests/`.
