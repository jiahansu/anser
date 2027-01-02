# launcher/

- `anser-launcher.mjs` — the program: its commands
- `lib/launcher.mjs` — the service at work: look, report, poll, resume, stop
- `lib/judge.mjs` — what became of each agent; pure
- `lib/claude-code.mjs` — what is known of this CLI: its sessions, its settings, how one is resumed
- `lib/processes.mjs` — is it still the same process
- `lib/tmux.mjs` — where agents live on Mac and Linux
- `lib/home.mjs` — its folder per hub, settings, the environment of what it starts
- `lib/pair.mjs` — letting this computer in
- `test/played/` — hub, CLI and computer that the tests play with
- `pack.sh` — the files of a release
