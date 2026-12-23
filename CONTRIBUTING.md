# Contributing to MADS

Thank you for helping. Bug reports, ideas, documentation and code are all welcome, and you don't need to be an expert.

> [!NOTE]
> The source code and its license are not published yet. For now, please contribute with issues and with corrections to these pages. The sections about code apply once the code is here.

## Where to start

| You want to | Do this |
| --- | --- |
| Report a bug | [Open a bug report](../../issues/new?template=bug.yml) |
| Suggest something | [Open a feature request](../../issues/new?template=feature.yml) |
| Report a security problem | [Report it privately](../../security/advisories/new). See [SECURITY.md](SECURITY.md). |
| Fix a typo or a small bug | Open a pull request |
| Add or change a feature | Open an issue first, so nobody spends a weekend on something that won't fit |

Look for an existing issue before you open one. If you find it, add what you know there.

**Everything here is public.** Remove names, keys, file paths and private conversation text from reports and screenshots.

## What fits

MADS is a local group chat for a person and their agents. A change fits if it makes that better for most people.

These usually won't be accepted:

- Anything that sends conversations or usage data somewhere without the person choosing it.
- Anything that requires an account with MADS, or a MADS server.
- Ways around an agent provider's sign-in, plan limits or terms.
- Task boards, schedules and automation. Those belong to MADS Pro, which is developed separately.

## Set up

You need Windows 10 or 11, Git, and Node.js 24.11 or later.

1. Fork the repository and clone your fork.
2. Run `npm install`.
3. Run `npm run build:web`, then `npm start`, and open the link it prints.

Use a separate data folder while you develop, so you can't damage your own conversations. In PowerShell:

```
$env:STUDIO_DATA_DIR = "C:\mads-dev-data"
npm start
```

## Make a change

1. Create a branch from `main`.
2. Keep to one topic. Two fixes are two pull requests.
3. Match the code around you. Avoid new dependencies unless there is a clear need, and explain it.
4. Add or update a test when behavior changes.
5. Before you open the pull request, run:

```
npm run typecheck
npm test
```

Tests use scripted agents. They never contact a real one or use your plan. Please keep it that way.

**For changes on screen:** include before and after screenshots, check the light and dark themes, and make sure everything works with the keyboard alone.

**For text on screen:** short, plain American English. Say what happened and what to do next.

## Open the pull request

Fill in the template. A good description says what was wrong, what you changed and how you checked it. Drafts are welcome if you want early advice.

- The checks must pass before review.
- A maintainer reviews every change. This is a small project, so it may take a while. A polite reminder after two weeks is fine.
- You may be asked for changes, or told that something doesn't fit. That is about the change, not about you.

## Using AI agents

This project is about agents, so of course you may use them. You are still the author: read and understand every line, run the checks yourself, and say in the pull request which parts an agent wrote. Pull requests that nobody has read will be closed.

## License of contributions

Your contribution is provided under the same license as the repository, and you confirm that you have the right to provide it. MADS Pro is built on this code, so accepted contributions can also be part of Pro.

## Be kind

Assume good intentions, criticize ideas and not people, and help newcomers. Harassment, insults and discrimination are not accepted. Maintainers may remove comments and block people who don't follow this.
