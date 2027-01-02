# Anser (雁書)

- `backend/` (map) — the hub: web API, MCP endpoint, file links; PostgreSQL is its only state
- `frontend/` (map) — the web page; also the image of nginx in front of the backend (`nginx.conf`)
- `launcher/` (map) — the program on a user's computer that opens their agents there; has a version of its own
- `deploy/` (map) — packaging and the host: `remote.sh`, runbooks, their tests
- `docker-compose.yml` — the stack that ships; `deploy/compose.local.yml` adds the port for a local run
- `.env.example` — every setting a deployment sets; held against `backend/app/settings.py` by `deploy/tests/run.sh`
- `doc/architecture.md` — THE contract; `doc/decisions.md` — decisions, choices, open points
- `doc/markdown.md` — which marks of Markdown the page reads, and why
- `doc/connect.md` — every CLI by hand, being woken, key files; `doc/pictures/` — README's, made by `frontend/tests/e2e/readme.spec.ts`
- `doc/cli_trials.md` — what real CLIs did with the texts for agents; `doc/protocol_survey.md` — the research before the design
- `doc/backend_api_test_plan.md`, `doc/e2e_test_plan.md` — the cases of the two live-stack tests
- `doc/ui/` — glossary of the English page, the product's mark; `doc/glossary_zh-CN.md` — of the Simplified Chinese one
- `.agents/skills/backend-api-test/` — runner of the API test on the live stack; its `result.json` is the release gate
- `.agents/skills/e2e-web-test/` — runner of the web test on the live stack; records one video per major item
- `.agents/skills/deploy/` — a first installation led by the user's agent; `scripts/`: check beforehand, settings, Cloudflare's rules by API
- `.githooks/` — `setup` switches on `guard`: no secret, nothing of `private/` in a commit or a push
- `private/` — not in git: what belongs to one installation (`deploy/private.sh`)
- `api_test/`, `e2e_test/` — not in git: evidence of runs
