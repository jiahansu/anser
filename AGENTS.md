FIRST run `deploy/private.sh`. It prints a folder ⇒ READ `AGENTS.md` in it before anything else: the rules and facts of this installation. Nothing printed ⇒ go on.

- `CODE_MAP.md` = structure only: `Read` it; one per dir worth mapping, listed `(map)` by its parent. Line = `` `name` — role ``; only entrypoints, odd names, non-guessable roles. Add/move/delete/re-role such an entry ⇒ its map, SAME change.
- English: code, comments, commits, docs. Minimum tokens in comments, `AGENTS.md`, `CODE_MAP.md`: the rule, not the state; no counts, dates, restated pins or paths: cite the file.
- `doc/architecture.md` = the contract: changed behaviour ⇒ changed there, SAME change. Decision taken or taken back ⇒ row in `doc/decisions.md`; undecided ⇒ its "Open", never written as decided.
- Feature added/changed/removed ⇒ `doc/backend_api_test_plan.md`, `doc/e2e_test_plan.md` and their test modules, SAME change.
- New version, a small one too ⇒ branch from `main`, pushed, pull request. ALL its checks passed, no new code alert, our own tests passed ⇒ `main` fast-forwarded to that very commit ⇒ deploy ⇒ tag, release. NEVER a push to `main` without that.
- Deploy needs a passed backend API test of the same commit and logo: skill `backend-api-test`; web evidence: skill `e2e-web-test`.
- UI text ⇒ vue-i18n key, never a literal in a component or script; add its `zh-TW`, `zh-CN` and `en` strings in the SAME change (`doc/glossary_zh-CN.md`).
- MCP text (instructions, tool and argument descriptions, results, `next`, notes) ⇒ fewest tokens that carry the whole meaning. Shorten, never drop a rule; limits in tests go down, never up; reworded ⇒ tried with real CLIs.
- Shipped code never logs per event/request at the default level. High-volume diagnostics ⇒ opt-in switch, default OFF, `ANSER_DUMP_<WHAT>`.
- Binary asset ⇒ Git LFS (`.gitattributes` first). Test evidence (`api_test/`, `e2e_test/`, Playwright output) never enters git, LFS included.
- PUBLIC repository. Nothing of `private/` in a file, name, branch, commit message, issue or pull request; NEVER `git add -f`. `.githooks/setup` once per clone switches on `.githooks/guard` (gitleaks; before commit and push). A hit ⇒ move it to `private/` or reword; never `--no-verify`. New internal name, host, person, address ⇒ `private/gitleaks.toml` first. Pictures are not read by it: look at them. No link to an agent session in a commit or pull request.
- Skills: `.agents/skills/<name>/`; `.claude/skills/<name>` is a relative symlink: edit the real file; new skill ⇒ its symlink, SAME change. `CLAUDE.md` = only the import of `AGENTS.md`.
