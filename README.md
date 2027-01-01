<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/title-dark.svg">
    <img src="assets/title-light.svg" alt="swarm-brief" width="380">
  </picture>
</p>

<p align="center">One short brief on all your Claude Code subagents, in a pane beside the chat.</p>

![Eight agents build a web shop. One starts looping, and a click on Go to agent opens its screen, where it asks what to do](assets/swarm-brief-tour.gif)

## Commands

| You type | What happens |
| --- | --- |
| `/swarm-brief` | Live summary: who needs you, what's wrong, what's done |
| `/swarm-brief demo` | Plays a made-up swarm, costs no tokens |
| `/swarm-brief <agent name>` | Sums up that agent in a few lines |
| `/swarm-brief ask <agent name> <message>` | Sends that agent your message |

A colored strip shows every agent: green done, amber needs you, red wrong, gray working or stopped. Agents named after the same part share a row (`build checkout`, `fix checkout (2)`), and healthy rows fold into one line. Click any row to open it. An open problem comes with a button that takes you to the agent, or puts a message about it in your prompt if the agent is gone. A final wrap-up shows what is left for you.

The pane opens by itself at 4 running agents in a terminal 144+ columns wide. It covers the task at hand: a new workflow, or agents started after 2 quiet minutes, start a new count, and problems left from earlier tasks fold into one line. Close it and open it again to start fresh: finished agents you have seen are gone, open problems stay.

## Install

```
claude plugin install swarm-brief --marketplace chrisjacksonn/swarm-brief
```

Then try `/swarm-brief demo` in Claude Code.

To remove it: `claude plugin uninstall swarm-brief@swarm-brief`

## What it flags

- **Needs you:** a permission prompt, question or plan has waited 10 seconds.
- **Stalled:** nothing from the agent or its model for 5 minutes, with no tool running.
- **Looping:** the same tool call failed 3 times in a row, or was made 4 times and brought nothing new.
- **Clashing:** two agents at work edited the same file. Handing it to a subagent of its own is fine.
- **Failed:** an agent failed, or went silent for good.

Each brings a popup and a row above the prompt. Click the row to open that agent. Agents stopped on purpose are not flagged: they share one gray line.

Not seen: web fetch and search prompts, and shell edits.

The rules are plain code, with limits in `hooks/register.tsx`. A small model (Haiku) words the results and summary, at most once a minute, and judges which problems are still open. When in doubt, they stay open.

## Architecture

```mermaid
flowchart TD
    cc["Claude Code<br/>agent events"] --> reg["register.tsx<br/>the wiring"]
    reg --> trk["tracker.ts<br/>one record per agent"]
    reg <--> cmd["commands.ts<br/>handles /swarm-brief"]
    trk <--> past["past.ts<br/>survives a reload"]
    trk --> chk["checks.ts<br/>the rules"] --> brf["brief.ts<br/>the words"]
    trk --> prt["parts.ts<br/>groups agents"] --> brf
    prt --> wrt["written.ts<br/>the Haiku call"] --> brf
    trk & chk --> alr["alerts.tsx<br/>row above the prompt"]
    brf --> pane["pane.tsx<br/>the pane"]
```
