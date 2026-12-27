# AGENTS.md

**Read [`CLAUDE.md`](./CLAUDE.md) first — it is the single source of truth** for
this repository: architecture, commands, branching, CI, testing, deployment,
the PM tooling, and the release train.

This file used to be a parallel copy of those sections. That failed the way
duplicated documentation always fails: on 2026-07-25 the two files disagreed on
four separate facts, including flatly contradicting each other about what
`ci.yml` does. Everything shared now lives in `CLAUDE.md` only, so the two
cannot drift again. What remains here is the delta for non-Claude agents
(Antigravity `agy`, Gemini CLI, OpenCode, Codex).

## What to skip in CLAUDE.md

These sections describe Claude Code specifics and do not apply verbatim:

- **gstack** — the `/browse`, `/gstack-ship`, `/review` … table in `CLAUDE.md` uses
  Claude Code's slash-command names (mostly unprefixed; `gstack-ship` is the
  exception) and `Skill` tool. Use the host-specific
  install and skill-loading instructions below instead.
- **Startup (agent sessions)** — `.mcp.json` auto-spawn is Claude Code behaviour.
  The PM daemon facts in that section (watcher singleton, "expect many
  daemons", the `npm run pm:*` loop, the Jira project-key allowlist) are true
  for every harness.

Wherever `CLAUDE.md` says "invoke it using the Skill tool", use your own
harness's equivalent (`view_file` on the skill's `SKILL.md` in Antigravity,
`read_file` in Gemini CLI, or the `skill` tool in OpenCode).

## Installing gstack (`garrytan/gstack`)

`gemstack` is retired and no longer the `gstack` source. The canonical upstream
repository is [`garrytan/gstack`](https://github.com/garrytan/gstack), bootstrapped
by [`scripts/install-gstack.sh`](./scripts/install-gstack.sh):

```bash
# Clone/update garrytan/gstack into ~/.claude/skills/gstack and register skills:
./scripts/install-gstack.sh --host agy --pack full   # Antigravity CLI (agy)
./scripts/install-gstack.sh --host auto --pack full  # every detected agent

# Or directly from a standalone clone:
git clone --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack
cd ~/.claude/skills/gstack && ./setup --host agy --pack full
./setup --status
```

A bare setup links only gstack's Core-10 skills since v1.106.4.0. Add
`--pack full` to either command to link the rest, which the routing below needs
for `document-release`, `retro`, `design-consultation`, `design-review`,
`context-save`, `context-restore` and `health`.

## Skill loading by harness

- **Antigravity (`agy`):** `./scripts/install-gstack.sh --host agy --pack full` runs
  `./setup --host agy` (which generates `~/.claude/skills/gstack/.agy/skills/gstack-*/SKILL.md`
  and symlinks `~/.gemini/antigravity-cli/skills/gstack-*`) and bridges
  Antigravity's migrated global config root (`~/.gemini/config/skills` and
  `~/.gemini/config/skills.json`) so all `gstack-*` skills are discovered
  globally (prefixed with `gstack-` so `/gstack-plan-*` does not shadow
  Antigravity's built-in `/plan`). Project skills live in `.claude/skills/<name>/SKILL.md`
  and are discovered via `.agents/skills.json` (plus `.agents/skills -> ../.claude/skills`
  for Gemini CLI and Codex) so project skills never drift across harnesses. Both
  appear in `<skills>` in your system prompt. Load a skill by reading its
  `SKILL.md` with `view_file` (read remaining line ranges if truncated at 800
  lines). When a `gstack` skill references Claude Code tool names, translate
  them to Antigravity tools:
  - `Bash` → `run_command`
  - `Read` → `view_file`
  - `Write` → `write_to_file`
  - `Edit` → `replace_file_content` (or `multi_replace_file_content` for multiple blocks)
  - `Agent` → `invoke_subagent`
  - `AskUserQuestion` → `ask_question`

  Tool names follow the [official supported-tools list](https://antigravity.google/docs/hooks#supported-tools).

- **Gemini CLI (`gemini`):** Reads `GEMINI.md` and loads skills from
  `.agents/skills/<name>/SKILL.md` and `~/.gemini/skills/`. In GitHub Actions
  (`run-gemini-cli` workflows), `GEMINI_CLI_TRUST_WORKSPACE: 'true'` is required
  so `gemini` trusts the checkout.
- **OpenCode:** Loads skills from `.opencode/skills/` and
  `~/.config/opencode/skills/`. Check `available_skills` in your system prompt
  and load the closest match with the `skill` tool.
- **Capy (cloud threads):** load the `gstack` skill listed in this project's
  Drive. Project Setup installs the checkout at `~/.local/share/gstack`; do
  not clone a second copy. Use the Drive skill's bootstrapper from the repo
  directory for the install check or worker-local refresh, and source the
  printed `GSTACK_LAUNCH_FILE` in each shell that runs gstack commands. For
  workflow paths and model routing, use the installed checkout's
  `capy/skill/gstack/SKILL.md` after the check: the Drive bridge may describe
  an older release. In current gstack, Capy uses `ship/SKILL.md` for
  `/gstack-ship` and `autoplan/DRIVER.md` for `/autoplan`. The Codex profile
  lives under `${CODEX_HOME:-$HOME/.codex}/skills/` (`gstack-ship` keeps one
  prefix); it is not the same thing as the thread's model or a Codex CLI
  installation. Use the project's `tasa-pr-review` skill for independent
  PR review and follow repository and crew rules for merging.

## Skill routing

Use the [routing in CLAUDE.md](./CLAUDE.md#skill-routing) with your harness's
installed skill names (for example, `gstack-review` on Antigravity). In Capy,
read non-gstack skills directly; use the project Drive bridge above for gstack.

## Editing this file

Add something here only if it is **false or inapplicable for Claude Code**.
Anything true for every agent belongs in [`CLAUDE.md`](./CLAUDE.md). Restating a
shared fact here recreates the drift this file was collapsed to prevent.
