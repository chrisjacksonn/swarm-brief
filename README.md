<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/title-dark.svg">
    <img src="assets/title-light.svg" alt="swarm-brief" width="380">
  </picture>
</p>

<p align="center">One short brief on all your Claude Code subagents, in a pane beside the chat.</p>

![The swarm-brief pane filling in while seven subagents work](assets/swarm-brief.gif)

## Commands

| You type | What happens |
| --- | --- |
| `/swarm-brief` | Live summary: who needs you, what's wrong, what's done |
| `/swarm-brief <agent name>` | Sums up that one agent in a few lines |
| `/swarm-brief ask <agent name> <message>` | Sends that agent your message |

The pane also opens by itself at 4 running subagents if the terminal is at least 144 columns wide. Otherwise, type `/swarm-brief`.

Agents that are simply working are listed with what they are doing right now. Click a line that is cut short to read all of it.

When an agent needs you or looks wrong, a row above the prompt says so. Click it to go to that agent.

## Install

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
    reg <--> cmd["commands.ts<br/>handles /swarm-brief"]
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
