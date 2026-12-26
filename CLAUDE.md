## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in `SiddharthMuramkar/introspect`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary; each label equals its role name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Branches and worktrees

Every new branch gets its own worktree at `.claude/worktrees/<name>`, with the branch and directory sharing the same name. From the repo root:

`git worktree add .claude/worktrees/<name> -b <name>`
