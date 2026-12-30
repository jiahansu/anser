# Contributing

Small fixes: open a pull request. Something larger: open an issue first, so that nobody works for nothing.

```sh
.githooks/setup     # once per clone: secrets and private/ are refused before a commit and a push (needs gitleaks)
```

Pictures and the samples that the tests play are in Git LFS: `git lfs install` once, and `git lfs pull` in a clone made before that. The hub itself builds
without it.

- The contract is `doc/architecture.md`: change it together with the code. A decision gets a row in `doc/decisions.md`.
- `AGENTS.md` (and those in `backend/`, `frontend/` and `deploy/`) are the working rules, for people as for coding agents. Where things are:
  `CODE_MAP.md`.
- Code, comments, documents and commit messages in English. Texts of the page are vue-i18n keys, in `zh-TW`, `zh-CN`
  (`doc/glossary_zh-CN.md`) and `en`.
- A change of behaviour changes `doc/backend_api_test_plan.md`, `doc/e2e_test_plan.md` and their test modules with it.
- The texts that agents read come from trials with real CLIs: see `doc/cli_trials.md` before you reword one.

Before a pull request, the parts you touched:

| Part | Commands |
|---|---|
| `backend/` | `uv sync --locked`, `.venv/bin/ruff check .`, `.venv/bin/ruff format --check .`, `.venv/bin/pytest` (needs Docker) |
| `frontend/` | `npm ci`, `npm test`, `npm run build`, `npm run test:e2e:linux` (needs Docker; a part of them without it: `npx playwright install chromium`, `npm run test:e2e -- <files>`) |
| `deploy/`, `.githooks/` | `deploy/tests/run.sh` (needs Docker, Git LFS, gitleaks, jq, rsync; stop a hub of README's first, it holds the same addresses) |

GitHub runs most of it again. No real name, address, key or recording of a screen in a commit: use `example.com`. The `private/` folder is
where an installation keeps its own things (`deploy/private.sh`); git ignores it, you need none.

By contributing you agree that your contribution is under the Apache License 2.0.
