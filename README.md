# swarm-brief

A Claude Code mod. When a session spawns many subagents, it keeps one short
brief on the whole swarm in a pane beside the chat, so you never have to open
agents one by one.

![The swarm-brief pane filling in while seven subagents work](assets/demo.gif)

Top to bottom: the counts, who needs you, what looks wrong, what finished since
you last looked, a one-line read, and the tokens the brief itself has used.
**Caught up** clears what finished.

## Commands

| You type | What happens |
| --- | --- |
| `/swarm` | Opens the pane, even while Claude is busy. When the pane has no room for everything, the whole brief is printed too. |
| `/swarm <agent name>` | Three to five lines about that agent. A few letters of the name are enough. |
| `/swarm ask <agent name> <message>` | Sends that agent your message, and wakes it up if it had finished. When the name could mean two agents, nothing is sent. |

It is `/swarm` because Claude Code has a `/brief` of its own and refuses that
name to a mod. The pane also opens by itself once 4 subagents are running, if
the terminal is at least 144 columns wide (110 once you have opened it yourself).

## Try it for one session

With this repo in `~/swarm-brief`:

```
claude --plugin-dir ~/swarm-brief
```

<details>
<summary>A test prompt: 6 read-only agents, one of them looping on purpose</summary>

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

You should see the pane open, the counts move, and `loop-probe: looping` under
LOOKS WRONG, with one notification. If the terminal is too narrow for the pane
to open by itself, type `/swarm`.

</details>

## Install it permanently

From your local copy:

```
claude plugin marketplace add ~/swarm-brief
claude plugin install swarm-brief@swarm-brief
```

Or from GitHub:

```
claude plugin install swarm-brief --marketplace chrisjacksonn/swarm-brief
```

To remove it, run `claude plugin uninstall swarm-brief@swarm-brief`, then
`claude plugin marketplace remove swarm-brief`.

## Change the limits

They are in one block at the top of `hooks/register.tsx`. A save reloads the
mod under `--plugin-dir`. Once it is installed, run `/reload-plugins`.

| Limit | Default | Meaning |
| --- | --- | --- |
| `stallMinutes` | 5 | Stalled: no activity for this long |
| `loopSameCalls` | 4 | Looping: the same call made this many times |
| `loopFailStreak` | 3 | Looping: the same call failing this many times in a row |
| `needsYouAfterSeconds` | 10 | Needs you: a permission prompt unanswered for this long. Raise it if auto mode is slow to decide. |
| `autoOpenAgents` | 4 | The pane opens by itself at this many running subagents |
| `newSwarmAfterIdleMinutes` | 30 | The counts start over when agents start this long after the last ones ended |
| `writeEverySeconds` | 60 | At most one model call per this many seconds |

Setting one of the first three to 0 turns that check off. The other limits,
such as which model is called, are in the same block.

## How it works

- **Needs you:** a permission prompt, or a plan to approve, has waited 10
  seconds for your answer.
- **Stalled:** no activity for 5 minutes. A tool call that is still running is
  not a stall, however long it takes.
- **Looping:** the same tool call failed 3 times in a row, even with edits in
  between, or was made 4 times with no successful edit in between.
- **Clashing:** two agents at work have edited the same file. Separate
  worktrees do not clash. Edits made by a shell command are not seen.
- **Failed or stopped early:** shown until you have looked.

These are plain rules, with no model. Haiku writes only what the agents found
and the one-line read, in one call for the whole swarm: only while the pane is
showing, only when an agent finished or a problem or prompt came or went, and
at most once every 60 seconds, plus one last time when the swarm ends. That is
the only network request the mod makes.

You get one notification when an agent starts needing you or first looks wrong,
and never a second one for the same problem.

Web fetches and searches are not followed, so an agent waiting on your
permission for one shows as stalled, not under NEEDS YOU.

## Architecture

`hooks/register.tsx` is the wiring. Its hooks only watch an agent's work: each
passes on what it was given and returns what came back. Every other file in
`hooks/` is plain functions with no engine calls.

```
agent events, and the agent list every 5 seconds
  -> tracker.ts     one record per agent, in memory
  -> checks.ts      the problem rules
  -> written.ts     when the model is called, what it is sent, how its reply is read
  -> brief.ts       all of the above in words
  -> pane.tsx       draws the words
commands.ts         what was typed after /swarm, and which agent a name means
past.ts             what is stored of the agents, so a reload finds them again
agents.ts, text.ts  small helpers the others share
```

The agents, open prompts, sent notifications and the written part are kept in
`$.state`, which survives a reload. The call history of running agents is not.

## What was not verified

It was run on Claude Code 2.1.358 on macOS, in a scripted terminal. Not tried,
or not seen to work:

- The **Caught up** button from the keyboard. The click works.
- A native notification. Only the fallback toast inside Claude Code was seen.
- The desktop app, VS Code and mobile. The tests draw the pane for each, but it
  was only looked at in a terminal.
- A plan waiting for approval under NEEDS YOU. Covered by tests only.
- `/swarm ask` to a workflow agent.
- Teammates in a terminal pane of their own. They raise no events, so they are
  counted but never judged stalled, looping or clashing.
- Sessions served to another machine, and Code Mode. The docs say a hook that
  watches a tool turns off a served call's live output and Code Mode's wait for
  a stopped result. What that changes in practice is not known.

## Tests

```
claude plugin test .
claude plugin validate . --strict
```
