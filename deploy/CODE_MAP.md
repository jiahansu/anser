# deploy

- `remote.sh` — every command, run on a developer's machine; reaches the host over SSH
- `host.sh` — its host side (Linux); also what the nightly job on the host runs
- `private.sh` — finds the untracked `private/` folder and the logo in it
- `snapshot.sh` — version and tree ids of the files as they are, id of the logo; asked by `remote.sh code` and the live-stack test runners
- `DEPLOY.md` — first installation: your steps and the host administrator's
- `OPERATIONS.md` — a shared host, versions, renewal, backups, recovery, troubleshooting, local run
- `compose.local.yml` — the host port, for a run on a developer's machine only
- `age/` — image of the tool that encrypts dumps
- `tests/run.sh` — packaging tests; `guard` attacks `.githooks/guard`; groups `real` (the real images) and `platforms` (both processors) on request
- `tests/host/` — image of the Linux container that plays the host in the tests: with cron, or with systemd; `start.sh` writes the file through which `host.sh` gets the tests' stub
- `tests/stub_backend.py` — stands in for the application in the other groups
