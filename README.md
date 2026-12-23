<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/MADS-Dark.svg">
  <img src="docs/images/MADS-Light.svg" alt="MADS" width="260">
</picture>

### Multi-Agent Development Studio

One group chat for you and your coding agents, on your own computer.

[Website](https://mads-website-two.vercel.app) · [Report a bug](../../issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

</div>

![A MADS chat in which one agent hands work to another](docs/images/chat.png)

## Why MADS

If you use more than one coding agent, you end up as the messenger: copying an answer from one window, pasting it into another, and explaining the background again. MADS puts everyone in one conversation. You write once, the agents hand work to each other, and you step in when a decision is yours.

## What it does

- **One conversation, several agents.** Talk to one agent or to a team, and choose who leads.
- **Handoffs.** An agent mentions a teammate with `@`, and the answer comes back to whoever asked.
- **Questions you can click.** When an agent needs a decision, you get buttons instead of a paragraph.
- **You control access.** For each project, choose which agents take part, what they can read and whether they can edit files.
- **Nothing is anonymous.** Each reply shows which agent wrote it and which model it used.
- **Yours to keep.** Conversations are stored on your computer, with attachments, search, project memory, export and backups.

<table>
<tr>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/question-dark.png">
  <img src="docs/images/question-light.png" alt="An agent's question shown with two answer buttons and a box for your own answer">
</picture>
</td>
<td width="50%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/access-dark.png">
  <img src="docs/images/access-light.png" alt="Project access settings for each agent">
</picture>
</td>
</tr>
<tr>
<td align="center">Answer a question with one click</td>
<td align="center">Decide what each agent can see and do</td>
</tr>
</table>

## Agents

MADS works with the agents you already use. You sign in to each one with your own account, and its own plan and limits apply.

| Agent | What you need |
| --- | --- |
| Claude | Claude Code, installed and signed in |
| Codex | Codex, installed and signed in |
| GPT | A ChatGPT account |

You need at least one. Is your agent missing? [Suggest it](../../issues/new?template=feature.yml).

## Privacy

MADS has no server of its own. The app listens only on your computer (`127.0.0.1`), and your conversations stay there. What you send to an agent goes to that agent's provider under your account with them, just as if you used the agent directly. You choose what is shared, project by project.

## Requirements

- Windows 10 or 11. macOS and Linux are not tested.
- At least one of the agents above.
- Node.js 24.11 or later, to build it.

## Run it from source

There is no ready-made installer to download yet, so for now you build MADS yourself.

```
npm install
npm run build:web
npm start
```

Open the one-time link it prints.

To build the Windows installer, which is written to `dist-desktop`:

```
npm run build:web
cd apps/desktop
npm install
npm run dist
```

## How it is built

| Folder | What it is |
| --- | --- |
| `apps/broker` | The local service: conversations, agents, permissions and storage (TypeScript on Node, SQLite) |
| `apps/web` | The screens (React) |
| `apps/desktop` | The Windows app (Electron) |

Libraries and their licenses are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## MADS and MADS Pro

Everything described on this page is in MADS, which is free. **MADS Pro**, in preparation, is a paid version for people who want the work planned and run for them: a task board, schedules and automation. It is built on this code and kept in a separate repository. MADS is complete without it.

## Take part

- **Found a bug or have an idea?** [Open an issue](../../issues/new/choose).
- **Want to change something?** Start with [CONTRIBUTING.md](CONTRIBUTING.md).
- **Found a security problem?** Please [report it privately](../../security/advisories/new), not in an issue.

## License

MADS is open source under the [Apache License 2.0](LICENSE). You can use, change and share it, also commercially. The license does not cover the MADS name and logo, so please give your own version another name.

---

MADS is an independent project. It is not made or endorsed by Anthropic or OpenAI. Claude, Codex and ChatGPT are names of their respective owners.
