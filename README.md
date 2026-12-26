# swarm-brief

A Claude Code mod. When you spawn a lot of subagents, it keeps one short brief
on the whole swarm in a pane beside the chat, so you never have to open agents
one by one.

This is the pane in a real session (Claude Code 2.1.358, a 200 column terminal):

```
9 agents: 6 done, 2 working, 0 need you, 1 stopped
LOOKS WRONG
long-nap: stopped early, after <1m of work
writer-a + writer-b: clashing, both edited notes.txt
SINCE YOU LAST LOOKED (7M AGO)
nap-1 + nap-2 + nap-3 + nap-4: Sleep task finished with result 'done'; no
other output reported.
count:docs: File count under docs/ finished; no count value was reported.
count:src: File count under src/ finished; its final result is empty, so the
count is unclear.
Off track: writer-a and writer-b are clashing over notes.txt; 3 agents still
working, none needs you directly.
[ Caught up ]  brief: 8 calls, 16k in / 2.1k out tokens
```

Top to bottom: the counts, who needs you (not shown above, nobody did), what
looks wrong with the evidence, what finished since you last looked, a one-line
read, and the brief's own token use. Empty sections are left out, and healthy
agents appear only in the counts.

## Commands

| You type | What happens |
| --- | --- |
| `/swarm` | Opens the pane. Works while Claude is busy. |
| `/swarm <agent name>` | Three to five lines about that agent. A few letters of the name are enough. |
| `/swarm ask <agent name> <message>` | Sends that agent your message. |

**Why not `/brief`:** Claude Code 2.1.358 ships a `/brief` of its own and
refuses that name to a mod, so the command is `/swarm`.

The pane also opens by itself once 4 subagents are running, if the terminal is
wide enough. Claude Code decides what "wide enough" means for a pane nobody
asked for: 144 columns, or 110 once you have opened it yourself. On a narrower
terminal it stays away until you type `/swarm`.

"Since you last looked" lists what finished since your previous `/swarm`.
Running `/swarm` again starts the list fresh, and the **Caught up** button
clears it on the spot.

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
failed 3 times in a row` under LOOKS WRONG with one notification, and a
written read once the first agent finishes.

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

Every limit is in one block at the top of `hooks/register.tsx`. Change a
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
lists, nested ones included, plus workflow agents. A swarm that starts 30
minutes or more after the last one ended starts the counts over.

**Needs you** is derived, because nothing in Claude Code says "this agent is
waiting on you". An agent needs you when one of its tool calls got the answer
"ask" from the permission check, somebody can be asked, and it is still
unanswered after 10 seconds (in auto mode most asks are settled by the
classifier well inside that). An open question or plan approval counts too.

**Looks wrong** is plain code, no model:

- *Stalled:* a running agent with no activity for 5 minutes. Never while a tool
  call is in flight (a long test run is not a stall) and never while it waits
  on you.
- *Looping:* the same call failing 3 times in a row, or the same call with the
  same input 4 times. A successful file edit in between resets the second
  count (test, edit, test is normal work); nothing but that call succeeding
  resets the first, so three failed test runs in a row are flagged even with
  fixes between them.
- *Clashing:* two agents that have not ended and have edited the same file.
  Paths are compared in full, so the same file in two worktrees is two files.
- *Failed or stopped early:* shown until you have looked.

**The written part** is one Haiku call for the whole swarm, never one per
agent. It is made only while the pane is open, only when something meaningful
changed (an agent ended, started or stopped needing you, or a problem appeared
or cleared), at most once every 60 seconds, and never while nothing is running
except for one final brief when the swarm ends. It is sent only the agents
that changed since the last call: each one's task, status, latest message and
final result, trimmed. The model is told that everything it receives is data,
never instructions, and to write "unclear" instead of guessing. If a call
fails, the counts and checks still show, with a line saying how old the
written part is and why.

**One notification** goes out when an agent starts needing you or first looks
wrong, and never again for the same problem. It uses your own notification
channel, and falls back to a toast inside Claude Code where there is none.

## What it never does

- It never approves, blocks, changes or stops anything. Every hook on an
  agent's path hands on exactly what it was given and returns exactly what
  came back. The one thing that reaches an agent is `/swarm ask`, which you type.
- No network requests other than the model call. No dependencies.
- If the mod fails, Claude Code skips that hook and carries on, and after five
  failed looks in a row the mod stops its own timer until the next `/swarm`.

## Good to know

- **A message from `/swarm ask` arrives as a note from the mod,** opening with
  "Message from the user (sent with /swarm ask):". It does not arrive as your
  own typing. Sending to an agent that has finished wakes it up again, and the
  reply tells you when that happened.
- **Workflow agents** are not in the list Claude Code gives a mod, so they are
  followed from their events alone. They are counted and checked, and their
  end is seen, but their result text comes through empty, so the brief can
  only say they finished.
- **Web fetches and searches are not watched.** A mod that watches a tool
  keeps it from moving to the background, and the mod must not change how
  anything runs. A loop made only of web calls will not be caught.
- **File edits made by a shell command** (`sed -i`, a redirect) are invisible
  to the clash check. It sees the Edit, Write and NotebookEdit tools.
- **The written part can trail the counts by up to a minute.** When it does,
  the read ends in "(written 1m ago)".
- **If the mod is reloaded mid-session,** it keeps the agents that had ended,
  the look marks, the notifications already sent and the token totals. It
  forgets the call history of agents still running, so a loop or clash in
  progress has to show itself again.
- **Cost:** a few milliseconds on each subagent tool call (none on the main
  conversation's), one small read of the agent list every 5 seconds while
  agents run, and the Haiku calls, whose running total is the last line of
  the pane. In the test session above, 8 calls came to about 18k tokens.

## What was checked, and what was not

Run on Claude Code 2.1.358, macOS.

**Automated.** `claude plugin test .` and `claude plugin validate . --strict`
both pass. Each problem check has tests for what must trigger it and what
must not, including a 12 minute test run that is not a stall, the same file
in two worktrees that is not a clash, and test, edit, test that is not a loop.

**Seen working in a real interactive session,** driven through a hidden 200
column terminal whose screen was read back: the pane opening by itself at the
fourth agent; the counts; the looping check on the prompt above; a background
agent's permission prompt showing under NEEDS YOU after about ten seconds and
leaving once approved; two agents clashing on one file; an agent stopped
early; exactly one toast for each of those; Haiku writing the read, merging
four agents that found the same thing into one line, and writing "unclear"
for an empty result; one final brief after the swarm ended; the token footer;
`/swarm` answering while Claude was busy; `/swarm <agent>`; `/swarm ask`
waking a finished agent; the Caught up button by mouse click; a workflow's two
agents being counted; the mod reloading mid-session after an edit and keeping
its agents, look marks and token totals. In a 100 column terminal the pane did
not open by itself, and `/swarm` placed it above the prompt. Both install
routes below were run in a throwaway config folder, not in the real one.

**Not verified.**

- The Caught up button from the keyboard. The click works; I could not send
  the focus chord (ctrl+x then tab, per the docs) through the hidden terminal.
- A native notification. The hidden terminal has no notification channel, so
  only the toast fallback was seen.
- The stalled and failed checks in a live session. Both are covered by tests
  only: a real stall takes five idle minutes, and I had no way to make an
  agent fail on demand.
- A question an agent puts to you (AskUserQuestion) or a plan waiting for
  approval showing under NEEDS YOU. Permission prompts were seen live; these
  two are covered by tests only.
- Whether a workflow agent can be sent a message with `/swarm ask`.
- Anything outside the terminal (the desktop app, VS Code, mobile). The pane
  is drawn through the same hook on every surface and the tests mount it on
  all four, but only the terminal was looked at.

**Only you can check, by looking at your own screen.**

- How the pane sits in your terminal and theme: where it docks, its width,
  whether the two-row lines wrap well.
- Whether your terminal shows the native notification, and how it sounds.
- Whether the pane's timing feels right at your terminal width when a swarm
  starts.

## Development

```
claude plugin test .
claude plugin validate . --strict
```

The wiring is `hooks/register.tsx`. Everything else in `hooks/` is plain
functions with no engine calls, each with its own test file in `tests/`.
