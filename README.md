# PR Tour

An [Orca](https://github.com/stablyai/orca) plugin that lists the PRs waiting for your review, in
the order to review them, and has your own agent CLI write a guide for each one. You can then
review from the guide and post the review to GitHub without leaving Orca.

![PR Tour: understand the PR, then tour the diff. A guide's what, why and impact above a tour stop](assets/cover.png)

Each guide has:

- the risk, and what must happen before merge
- findings, each with a comment you can post
- what the PR does, why, and its impact
- a tour of every changed file, in reading order
- what changed since your last review

![A PR Tour guide: risk, findings, the changes by area and the tour](assets/guide-overview.png)

Everything runs on your machine with your own `gh` and agent sign-ins. Nothing reaches GitHub
until you press **Post to GitHub**.

## Install

You need Orca 1.4.259 or newer, `gh` signed in (`gh auth status`), and one agent CLI installed and
signed in: `claude` (Claude Code), `codex` (Codex), `cursor-agent` (Cursor), `copilot` (GitHub
Copilot), `gemini` (Gemini CLI), `droid` (Factory Droid), `qwen` (Qwen Code) or `pi` (Pi). Pick it
in Settings. Claude Code and Codex have been checked end to end with `scripts/verify-agent.ts`.

```sh
orca plugin install adamthewilliam/orca-pr-tour
```

Orca lists what the plugin can access and prints the same command with `--approve <fingerprint>`.
Run that, then open the **Reviews** panel: the gauge icon in the right sidebar's tab bar.

Guides are read from a local clone, so add each repository you review to Orca as a project.

## Use it

### The queue

<img src="assets/panel-queue.png" width="400" alt="The Reviews panel listing a PR with a medium risk badge and its tour progress">

The panel checks GitHub every 2 minutes, or when you press refresh. It lists:

- PRs that request **your** review
- PRs for the **teams** you list in Settings, tagged with the team
- **Your PRs**, if you turn it on, so you can see the guide your reviewers get

Order: new commits since your review first, then high risk to low, then whoever has waited
longest. **Not queued** and **Your PRs** stay folded underneath.

The first time a repository shows up, the panel asks whether to keep guides up to date there.
Until you say yes, each PR gets a **Generate** button instead.

### The guide

Press a queue row to open its guide in an editor tab. It starts on the overview (risk, findings,
the changes by kind), then walks through the PR one stop at a time.

![A tour stop: the stop list, the explanation above the diff, and a finding with its suggested comment under its line](assets/guide-stop.png)

- **Deep stops** explain one idea with only the hunks that show it.
- **Skim stops** show one example of a routine change and list the other files.
- Lockfiles, generated files and pure renames are skipped by design and listed last.

Your place in the tour is saved, so **Resume** picks up where you left off.

### Review and post

- Hover a line and press **+** to comment. Shift+**+** on a second line makes it a range.
- **Comment on file** comments on the whole file.
- A finding's **Add to review** turns its suggested comment into a pending comment.
- The review bar steps through pending comments with ‹ ›.

The draft is saved per PR, so closing the tab loses nothing.

**Finish review →** shows the blocker and major findings you haven't handled yet, then your comments and a
summary. Choose **Comment**, **Request changes** or **Approve**, then press **Post to GitHub**.

![Finish review: a finding to add or dismiss, the pending comments, the summary and Post to GitHub](assets/guide-finish.png)

If the PR moved since the guide was written, every line comment is checked against the new diff
first. Anything that no longer fits is shown for fixing, and nothing is posted.

### Ask about a selection

- Select lines of a diff, or any text of the guide, and press **Ask about this**. The Ask panel
  opens beside the guide with the selection attached. **Ask** in the corner asks about the PR as a
  whole.
- Pick the agent and model under the text (your Settings' by default). Search the list, or type
  any model name; for Claude Code you can also set the effort. Enter sends, Shift+Enter
  starts a new line. With Claude Code, a ring beside the picker shows how much of the model's
  context the last answer took. The agent gets the selected lines, that file's diff and the guide's summary,
  with the same read-only access as a guide run.
- Ask for a comment ("add a comment here") and the agent proposes it on a line of the PR. Each
  proposal shows as a card under the answer with **Add to review**: only the comment's text becomes a
  pending comment, on its lines (or on the file, when GitHub wouldn't take a comment there). Edit
  it on its card.
- Follow-up questions see the earlier ones. The send button turns into Stop while one runs; the
  bin clears the thread.

Questions are kept per PR, and the panel opens again where you left it open, so an answer that
lands while the guide is closed is there when you come back. They don't count against the daily
limit.

### Elsewhere in Orca

- **Status bar**: `PR tour: High risk` for the focused branch, or `Reviews: N`. Click it to open
  the guide.
- **Command palette**: `PR Tour: Check for review requests`, `Open guide for this branch`,
  `Generate guide for this branch`.

## Customise

In Settings → Plugins → PR Tour:

![PR Tour settings: agent harness, model, teams, team filter, daily limit and extra instructions](assets/settings.png)

- `Agent harness`: Claude Code or Codex.
- `Model`: passed as the agent's model flag. Empty uses the agent's default.
- `Teams`: GitHub teams to watch, as `org/team`, comma separated.
- Team filter: make guides only for team PRs that touch files your team owns (`CODEOWNERS`) and
  change at least 200 lines. Both are adjustable.
- `Daily limit`: automatic runs per day, 20 by default. **Generate** always works.
- `Extra instructions`: added to the agent's prompt for guides and for Ask, such as "Call out any
  change to money movement".
- `Let Ask search the web`: off by default. When on, Claude Code also gets `WebSearch` and
  `WebFetch` for questions in Ask, to check how a library or API behaves. It is told never to put
  PR content in a query or URL, but a PR could try to make it, so leave it off for code you can't
  share.

## What the agent can do

The agent runs in the background with read-only tools. Codex runs commands, but only inside its own
read-only OS sandbox; the others get file tools and no shell. PR Tour writes the PR's files for the
agent to read.

- Claude Code: `claude -p` with only `Read`, `Grep` and `Glob` (plus `WebSearch` and `WebFetch`
  in Ask when you allow the web), no MCP servers, no project settings
  or hooks, and no saved session.
- Codex: `codex exec --sandbox read-only`, its own OS sandbox.
- Cursor: `cursor-agent --print --mode ask`, its read-only mode; MCP servers stay off. The clone's
  `.cursor/rules`, `AGENTS.md` and `CLAUDE.md` still load: no flag turns them off.
- GitHub Copilot: `copilot --prompt` with only `view`, `glob` and `grep`; writes, shell, memory and
  built-in MCP servers are denied.
- Gemini CLI: `gemini --approval-mode plan -e none --allowed-mcp-server-names ""`, its read-only
  mode with no extensions or MCP servers. The clone's `GEMINI.md` and workspace settings still load.
- Factory Droid: `droid exec --only-tools Read,Grep,Glob,LS`.
- Qwen Code: `qwen --approval-mode plan --safe-mode`, its read-only mode with the clone's MCP
  servers, hooks, context files, extensions and skills off.
- Pi: `pi --print --tools read`, with no extensions, skills, context files or saved session.

Cursor and GitHub Copilot take the prompt on the command line, so their prompts carry less diff
(the prompt may take about 100,000 bytes, 30,000 on Windows); the rest is read from files.

The PR is fetched into `refs/pr-tour/*` in your clone, so your working tree isn't touched. It is
fetched over HTTPS from the PR's repository with `gh`'s credentials, not through your `origin`
remote, so an SSH key that asks for approval on each use (such as Touch ID) never blocks a
background run. Guides
are written to `.orca/pr-tour/` in the repo. During a run, the PR's files the agent reads are written to
`.orca/pr-tour-runs/<pr>/` (`ask-<pr>/` for a question) and removed when it ends. Both folders are added to `.git/info/exclude`
so they never show up in `git status`.

## Limits

- Prompts hold up to 180k characters of diff. Past that, the agent reads the remaining files with
  its tools, and the guide records which files it saw and how.
- The agent's line numbers can be wrong. A finding whose line isn't in the diff becomes a comment
  on the whole file.
- Line counts follow your git `diff.algorithm`, so they can differ a little from GitHub's.
- On your own PR, GitHub only takes comments, so there's no Approve or Request changes.

## Develop

No build step: Orca transpiles the TypeScript when it loads.

```sh
bun install && orca plugin types .
bun run typecheck && bun run lint && orca plugin test .
orca plugin dev watch .   # load into Orca and stream logs; Ctrl-C unloads
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how it works, where things are, pull requests and
releases.

## Credits

The Changes breakdown on the overview comes from
[Diff Breakdown](https://github.com/adamthewilliam/orca-diff-breakdown). File icons are
[Catppuccin for VSCode Icons](https://github.com/catppuccin/vscode-icons) (MIT). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
