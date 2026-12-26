# swarm-brief

A Claude Code mod that keeps one short brief on all of a session's subagents in a pane beside the chat.

![The swarm-brief pane filling in while seven subagents work](assets/demo.gif)

## Commands

| You type | What happens |
| --- | --- |
| `/swarm` | Opens the pane |
| `/swarm <agent name>` | Three to five lines on that agent |
| `/swarm ask <agent name> <message>` | Sends that agent your message |

The pane also opens by itself at 4 running subagents if the terminal is at least 144 columns wide. Otherwise, type `/swarm`.

## Try it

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

</details>

## Install

From a local copy:

```
claude plugin marketplace add ~/swarm-brief
claude plugin install swarm-brief@swarm-brief
```

Or from GitHub:

```
claude plugin install swarm-brief --marketplace chrisjacksonn/swarm-brief
```

To remove it: `claude plugin uninstall swarm-brief@swarm-brief`

## What it flags

- **Needs you:** a permission prompt, question or plan has waited 10 seconds for you. Prompts for web fetches and searches are not seen.
- **Stalled:** no activity for 5 minutes, with no tool call running.
- **Looping:** the same tool call failed 3 times in a row, or was made 4 times with no successful edit in between.
- **Clashing:** two agents at work edited the same file. Edits made by shell commands are not seen.
- **Failed:** an agent failed, or was stopped before it finished.

These are plain rules. A small model (Haiku) only words what the agents found and the one-line read, at most once a minute.

The numbers are in one block at the top of `hooks/register.tsx`.

## Architecture

```mermaid
flowchart TD
    cc["Claude Code<br/>agent events and agent list"] --> reg["register.tsx<br/>the wiring"]
    reg --> trk["tracker.ts<br/>one record per agent"]
    reg <--> cmd["commands.ts<br/>handles /swarm"]
    trk <--> past["past.ts<br/>kept in $.state for a reload"]
    trk --> wrt["written.ts<br/>the Haiku call"]
    trk --> chk["checks.ts<br/>the rules"]
    wrt --> brf["brief.ts<br/>the words"]
    chk --> brf
    chk --> ntf["Notifications<br/>one per problem"]
    trk --> ntf
    brf --> pane["pane.tsx<br/>the pane"]
```

`register.tsx` is the only file that talks to Claude Code: it makes every call and passes data between the others. The rest, also in `hooks/`, are plain functions.

<details>
<summary>Not verified</summary>

It was run on Claude Code 2.1.358 on macOS, in a scripted terminal. Not tried, or not seen to work:

- The pane's **Caught up** button (clears what finished) from the keyboard. Clicking it works.
- A native notification. Only the toast inside Claude Code was seen.
- The desktop app, VS Code and mobile. Tests draw the pane for each, but it was only looked at in a terminal.
- A plan waiting for approval under NEEDS YOU. Covered by tests only.
- `/swarm ask` to a workflow agent.
- Teammates in a terminal pane of their own. They are counted, but never judged stalled, looping or clashing.
- Sessions served to another machine, and Code Mode. The docs say a mod that watches tools limits both.

</details>

## Tests

```
claude plugin test .
claude plugin validate . --strict
```
