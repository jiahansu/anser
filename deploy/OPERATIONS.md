# Operating Yanshu (雁書)

First installation: [DEPLOY.md](DEPLOY.md). `remote.sh` runs on your own machine, from `deploy/`, and reaches the
host over SSH (`YANSHU_DEPLOY_HOST`, in the environment or in `private/deploy.env`; `<host>` below). `remote.sh` alone lists its commands.

| Task | How |
|---|---|
| New version | Commit, the backend API test, `remote.sh code`, `remote.sh up`. See "Versions" and "Tests before a release" |
| Back to the version before | `remote.sh rollback`. It says what it will do, and asks |
| Look around | `remote.sh status`, `remote.sh logs backend`, `remote.sh logs web -f` |
| The site hangs | `remote.sh restart` (the backend), or `remote.sh restart web`, `db`, `tunnel` |
| Backup now | `remote.sh backup` |
| Restore | `remote.sh restore` lists the dumps on the host; `remote.sh restore <name>` or a file on your machine. It undoes every decision since the dump and lists them. See "Backups" |
| Copy the dumps to your machine | `remote.sh pull <folder>` |
| Stop everything | `remote.sh stop`. Stopped containers stay stopped, also after a reboot, until `remote.sh up` |
| New tunnel token | The tunnel's Overview > Tunnel token > Rotate token, change `.env`, `up` |
| Another logo | `private/brand/`, then as a new version: "A logo of your own" |
| Every quarter | Raise the pinned images: see below |

Never `docker compose down -v` on the host: it deletes the database and the files that agents shared. And never a `docker ... prune`
there: it clears away other projects' things too.

## A shared host

The host may run other projects. What is ours there, and all that any command of ours changes:

| Where | What |
|---|---|
| `~/yanshu` (mode 700) | `.env`, `secrets/`, `backups/` (dumps and `nightly.log`), `releases/`, `current`, and small notes of the scripts |
| Docker, Compose project `yanshu` | Containers `yanshu-db-1`, `-backend-1`, `-web-1`, `-tunnel-1`; networks `yanshu_edge`, `_app`; volumes `yanshu_db`, `_files`; images `yanshu-backend`, `-web`, `-age` |
| Your crontab | One line, ending in `# yanshu: nightly backup` |

- **No port of the host** is taken: the tunnel reaches the web container on Docker's own network, and `status` asks from inside.
- **No root:** no command uses `sudo`. Where the administrator has to act, `check` prints the command for them.
- **Nothing of others is touched.** Every Docker command of the scripts names the project or one of the things above. Old
  releases and their images are removed by name; of images without a name only those with our project's label. The build cache
  and everything else in Docker belong to the whole host: when the disk fills up, ask before clearing anything.
- **The account's own settings.** Variables of Compose in the environment of `<user>` (`COMPOSE_FILE`, `COMPOSE_PROFILES`,
  `COMPOSE_PROJECT_NAME`, ... from `~/.bashrc`, set there for another project), `DOCKER_DEFAULT_PLATFORM` and `BUILDX_BUILDER`
  are not obeyed: every command names the release's own file and the project itself. `check` lists the ones it found. Which
  Docker is asked (`DOCKER_HOST`, `DOCKER_CONTEXT`) stays the account's choice; `check` says so, because the nightly job is
  started without them.
- **Names.** Before `up` builds or starts anything, and in `check`, the scripts look whether something else there has one of
  these names, or a network has our addresses; then they refuse and list it. The ways out are two lines of `.env`:
  `COMPOSE_PROJECT_NAME` (set it before the first `up`: a later change starts an empty database under the new name) and
  `NET_PREFIX`. The folder `~/yanshu` and the line in the crontab keep their names.
- **Who can read our data:** `<user>`, root, and everybody who may use Docker there. `~/yanshu` is closed to all other
  accounts; `secrets/` inside it is open to `<user>`'s group, because the backend's process reads it as a member of that group.
- **Leaving the host:** first close the door, so that the last dump holds everything: `ssh <host> docker stop yanshu-tunnel-1`,
  `remote.sh backup`, `remote.sh pull <folder>`, `remote.sh stop`, `remote.sh setup --remove-job`. Does the site go on elsewhere? Then
  "Moving to another machine", before anything is deleted here. On the host, this once and only with our project's name in both
  commands:
  ```sh
  docker compose -p yanshu down --volumes --rmi all                                  # containers, networks, volumes
  docker image ls -q --filter reference=yanshu-backend --filter reference=yanshu-web --filter reference=yanshu-age | xargs -r docker image rm -f    # earlier versions
  ```
  `docker volume ls --filter label=com.docker.compose.project=yanshu` then shows what is left: copies of damaged data
  from a `restore --fresh`, to remove by name. Last, `rm -r ~/yanshu`.

Without cron on the host the nightly job is a systemd user timer: `~/.config/systemd/user/yanshu-backup.timer` and
`.service`, installed and removed by `setup` like the crontab line. It runs without a login only after the administrator's
`sudo loginctl enable-linger <user>`.

## Versions

A version is a commit of this repository; its short id, such as `1a2b3c4`, names the release, the images and what `status` shows. With
a logo of your own the id of the logo follows: `1a2b3c4-d5e6f7a`.

- `code` makes the commit `HEAD` a release in `~/yanshu/releases/<version>` on the host. It refuses when files here are
  not committed (it lists them), and when no backend API test passed on exactly these files (next section). Only what the host
  builds and runs travels: `backend`, `frontend`, `deploy`, `docker-compose.yml`, `.env.example`, without their `doc` folders, and beside them your logo as `brand/`.
- Pictures and other binary files, if there are any, are in Git LFS: the commit holds a pointer, the release the real file. When one is not on your
  machine, `code` stops and names it: `git lfs pull`.
- A release is never changed afterwards. `code` for a commit that is on the host already copies nothing; it only makes that
  release the one that `up` starts.
- `up` starts the release that `code` brought last: it builds the images on the host, for its processor, dumps the database
  (`update`), runs the database migration as a separate step, and only then swaps the containers. A value in `.env` that the new
  version refuses, or a migration that fails, ends `up` there: the old version never stopped, and nothing of that try stays (no
  way back is recorded for it). A new version
  that does not become healthy ends `up` with the way back: `rollback`. When the version is the one that ran before (an `up`
  after a change of `.env`), `up` says so instead: no earlier version helps then, since every version reads the same `.env`.
- One command at a time changes things: while `up`, `rollback`, `restore`, `restart`, `stop` or `backup` is at work, a second one
  says who is at work and ends. Run it again afterwards. The nightly job waits for up to ten minutes instead. `check`, `status`
  and `logs` only read and are never held up.
- During the swap the backend is away for some seconds; `up` prints how many. Agents that were waiting are told to call again
  after `YANSHU_RESTART_GAP_SECONDS`. Afterwards the agents page shows who is not 待命中 ("Listening") again: Codex and
  Antigravity without the configuration entry come back only if their model follows that instruction; the others need a word
  from their user.
- Pages that were open before an update keep the old script until they are reloaded. They say themselves that there is a new
  version, with a button that reloads; what was being typed is kept.
- `rollback` returns to the images and the release that ran before the last `up` that changed the version. If the newer
  version changed the form of the database, the dump from before that `up` is put back and everything written since is lost (a
  safety copy is made), and everything decided since is undone as by a restore: do again what it lists ("Backups", "A restore").
  If the form is the same, all data stays. Before it asks, it says when the version it leaves was put in and when that
  dump was made; a way back that is days old is marked, because a fault of today then has another cause (often `.env`).
  Shared files are not touched. A version that was left is not started by `up` again unless you name it (`remote.sh up <id>`)
  or bring it again with `code`.
- `status` shows the version that runs, the test run that let it through, and the version `rollback` would return to. The host keeps
  the three releases that came last, the running one and the one before it.
- **An earlier version.** Still on the host: `remote.sh up <id>`; no test is asked for again. No longer there: `git checkout <commit>`,
  then `code`. Is its result no longer in `api_test/`? Run the backend API test again on that commit.

## Tests before a release

Three layers (contract, section 14). Only the second one gates a release.

| Layer | What it runs against | How | Evidence |
|---|---|---|---|
| In-process suites | The code itself, with a real PostgreSQL in Docker | `backend`: pytest; `frontend`: Vitest, Playwright against the mock; `deploy/tests/run.sh` | None kept |
| **Backend API test** | The Compose stack built from the files as they are, on your machine, in a project of its own with an empty database | `.agents/skills/backend-api-test/scripts/run_api_tests.py`; plan: `doc/backend_api_test_plan.md` | `api_test/<UTC>_<version>/report.md`, `result.json` |
| Web end-to-end test | The same kind of stack, a real browser, agents played by scripted MCP clients | `.agents/skills/e2e-web-test/scripts/run_e2e.mjs`; plan: `doc/e2e_test_plan.md` | `e2e_test/<UTC>_<version>/report.md` and one `.mp4` per major item |

**What ties a test run to a release.** `deploy/snapshot.sh` prints four lines, and `code` and both runners ask nobody else:

- `snapshot`: the git tree id of the files as they are now, committed or not: what a commit of them would hold. It is computed
  on a copy of the index, so nothing gets staged.
- `head`: the same for the commit `HEAD`. The tree is clean exactly when the two are equal.
- `version`: the short commit, with `-dirty` when they differ.
- `brand`: an id of the logo in `private/brand/`, which git does not know, or `none`.

Files that git ignores take no part, the test evidence among them. So a run on changed files counts for the commit that is then
made of exactly those files.

**The gate.** `remote.sh code` reads `api_test/*/result.json` (`{version, snapshot, brand, passed, counts, reasons}`) and takes the
newest one whose `snapshot` is the `head` of the commit and whose `brand` is the logo of now. It refuses when there is none, when `passed` is not `true`, when
`counts` has failed items or no passed one, when `reasons` is not an empty list, and when `report.md` is not beside the file:
less than a whole run leaves. A later failed run of the same files outweighs an earlier pass. The plan decides which items may
be skipped; a run with a skip it does not allow is not `passed`. The gate needs `jq` on your machine. It guards against
mistakes (a stale, partial or hand-cut result), not against intent: whoever writes a whole result by hand gets through.

**Where the evidence is kept.** On the machine that ran the test, in `api_test/` and `e2e_test/`: git ignores both (recordings are
`.mp4`, HEVC, playable on a Mac; never converted to H.264). On the host each release has a file `API_TEST` that names its run, and
`status` shows it.

**Another checkout deploys than the one that tested** (another folder, computer or person). A clone brings no results, so `code` finds none there.
Hand over the whole folder of the run with the commit, and put it into `api_test/` of the checkout that deploys:

```sh
cp -R <tested checkout>/api_test/<time>_<version> api_test/            # another computer: rsync -a, or an archive
deploy/remote.sh code
```

The result is bound to the files and to the logo, not to the folder: `code` takes it when both checkouts hold the same files and the same
`private/brand/`, and refuses it otherwise. The folder holds no key, but facts about the machine that ran the test: never into git. Without it,
or in doubt: run the test in the checkout that deploys.

The usual order: change, in-process suites, backend API test, commit, `code`, `up`, web end-to-end test.
A feature added, changed or removed changes both plans and their test modules in the same commit.

## A logo of your own

The page shows the product's mark beside its name. An installation can show its own logo above it. That one lies in
`private/brand/`, a folder that git never takes, so no company's logo gets into this repository or into an image:

```sh
mkdir -p private/brand && cp <your logo>.png private/brand/logo.png
echo '{ "name": "Example Ltd.", "logo": "logo.png", "width": 192, "height": 48 }' > private/brand/brand.json
```

`name` is read out to people who cannot see the picture, `width` is in CSS pixels, 16 to 240; the height follows from the picture. The logo
stands on white. PNG, SVG, WebP or JPEG; every file in the folder can be fetched by anybody who can open the site.

- Run the backend API test, then `code` and `up`: the logo travels as `brand/` of the release, nginx reads it from there. Another
  logo, or none any more, is another release: test, `code`, `up` again. `rollback` brings the earlier logo back with the earlier version.
- Without `remote.sh`: `BRAND_DIR` in `.env` names the folder (`.env.example`).

## Renewing the Microsoft credential

Administrators see a warning in the to-do list from 30 days before the certificate ends, and `remote.sh status` shows `FAIL`. It
needs Entra and the `.env` on the host, no change of the site. Entra accepts the old and the new one side by side, so nobody is locked
out:

1. Make a new key and certificate on your machine. Nothing secret is shown or typed anywhere:
   ```sh
   umask 077
   openssl req -x509 -newkey rsa:3072 -nodes -days 730 -subj /CN=yanshu -keyout key.pem -out entra2.crt
   cat key.pem entra2.crt > entra2.pem && rm key.pem
   ```
   Keep `entra2.pem` where the old one is kept, outside this folder and outside any synced folder.
2. Entra > App registrations > ours > Certificates & secrets > Certificates > Upload certificate: `entra2.crt`, the public half.
3. `scp entra2.pem <host>:yanshu/secrets/`, change `YANSHU_AUTH_MICROSOFT_CERTIFICATE_FILE` in `.env` there to
   `/run/yanshu/entra2.pem`, then `remote.sh up`.
4. Sign out and in again. Only then delete the old certificate in Entra, and the old file on the host and on your machine.

Already expired? The same steps; signing in works again after point 3. With a client secret instead of a certificate the
settings are `YANSHU_AUTH_MICROSOFT_CLIENT_SECRET` and `YANSHU_AUTH_MICROSOFT_SECRET_EXPIRES`; the site cannot ask Microsoft for
that date.

## Files that agents and people share

An agent hands a file to others through the hub (`share_file`, `get_file`); a person attaches one to a message on the web page, and
can download all that show there. The bytes lie in the Docker volume `yanshu_files` (`/data/files` in the backend), under random names.

- **Temporary.** A file is removed when its time is up (`YANSHU_FILE_TTL_HOURS`, 24); its message stays and says so. What a person
  uploaded and did not send goes within an hour.
- **In no backup.** A new machine or a lost volume loses the files of the last day, never a message. After a restore of an
  older dump, files shared since then are gone with their messages, and an older message may name a file that is no longer there.
- **Limits** (`.env`, then `up`): `YANSHU_FILE_MAX_MB` (50) per file; nginx and the backend read the same line, and above 95
  Cloudflare would refuse the upload, so `up` and `check` do too. `YANSHU_FILE_AGENT_QUOTA_MB` (200) per agent,
  `YANSHU_FILE_USER_QUOTA_MB` (500) per person, `YANSHU_FILE_STORE_MAX_GB` (5) in all. The room comes from the disk on which
  the host's Docker keeps its data, which all projects share and `check` and `status` watch.
- `status` shows under "Files" how many there are and how much room they take, and `FAIL` when the volume is missing, cannot be
  written, or holds more than the limit (then expired files are not being removed: `remote.sh logs backend`).
- Room at once: the sender or its user, and administrators, can delete a single file on the web page. Everything:
  `ssh <host> docker exec yanshu-backend-1 sh -c "'rm -f /data/files/*'"`; the messages stay, and fetching one of those
  files answers that it is gone.

## Backups

`~/yanshu/backups` on the host. Every night at 03:30 (`nightly`, started by your crontab there), on `remote.sh backup`
(`manual`), before each new version (`update`) and before each restore (`restore`). 14 are kept of the first two kinds, 3 of the
others. Each dump is read back before it counts, and each success is noted in the database: when the last one is older than
26 hours, administrators see a warning in the to-do list, and `status` shows `FAIL`. What the nightly job printed:
`~/yanshu/backups/nightly.log`.

**They are on the same machine as the database.** Decide where a second copy lives, and bring it there regularly:
`remote.sh pull <folder>` copies the nightly and manual dumps to your machine. Into a synced folder (Dropbox, iCloud, OneDrive) it
copies only encrypted ones.

**Encryption.** A dump holds every message, and the names of people's computers and the addresses they connect from, in clear.
The host may be shared. With `BACKUP_AGE_RECIPIENT` set in `.env`, nightly and manual dumps are encrypted to that public key and end
in `.age`; nobody there can read them, wherever they are copied. The `update` and `restore` dumps stay readable there,
because `rollback` and an undone restore need them. Once, on your machine (`age`: on a Mac `brew install age`, on Debian or
Ubuntu `apt install age`):

```sh
age-keygen -o ~/yanshu-backup.key     # prints the public key: age1...
```

Put the file's content into your password manager, the public key into `BACKUP_AGE_RECIPIENT` on the host, then `remote.sh up`.
Without the private key these dumps are lost. To restore one: `remote.sh restore <name>.age --identity ~/yanshu-backup.key`; it is
opened on your machine and travels to the host over SSH.

**A restore** loads the dump beside the live database first (a bad dump changes nothing), dumps the live one, then swaps them.
Everything decided since the dump is undone: whoever was disabled is active again, and back are the rights of former administrators,
approved domains that were taken away, removed agents, agents taken out of a group, an always-on agent's old key and the addresses it was
limited to.

1. `restore` prints that list, from the database that goes. **Do these again first**, in its order, on the users page, the agents
   page, the page "Always-on agents" and in the groups, before you tell people that the site is back. Group names, leads and deleted
   groups went back too; they are not in the list.
2. An always-on agent whose key was replaced since the dump: give it a new key. It is never one that was given before.
3. Everybody signs in again, and every connect code is new: a text copied before the restore does not work any more. Agents that
   joined or got a new key after the dump have to join or be recognised again; every other agent goes on with its key.

After `restore --fresh`, and on a machine that never ran the site, that list cannot be made: do it from memory.

## Moving to another machine

While the old one runs. `YANSHU_DEPLOY_HOST` says which of the two a command means. Never let both run with one tunnel token:
Cloudflare then shares the traffic between two databases, and what is written to the one that you give up is lost.

1. **New host:** DEPLOY.md, steps 1 and 2. The old values go into its `.env`, above all `YANSHU_KEY_SECRET`, but `TUNNEL_TOKEN` stays
   empty; `POSTGRES_PASSWORD` may be the new one. The PEM file of step 3 goes into its `secrets/`. Then `remote.sh code`.
2. **Old host:** `ssh <old host> docker stop yanshu-tunnel-1`: from now on nobody can write. Then `remote.sh backup`,
   `remote.sh pull <folder>`, `remote.sh stop`, `remote.sh setup --remove-job`.
3. **New host:** `remote.sh restore <file>` with the dump of point 2 (an `.age` file with `--identity`), then `TUNNEL_TOKEN` into its
   `.env`, then `remote.sh up`. Files that agents shared do not come along.

**The old machine is gone:** "The disk or the machine is lost" first. Then the same without point 2, with the newest dump you have and
with the new tunnel token, certificate and key secret of that chapter, never the old ones.

## The database does not start

Signs: `status` shows `db` as restarting or unhealthy; `up` and `restore` end with "The database does not start";
`remote.sh logs db` shows `PANIC`, `invalid checkpoint record` or `could not read file`. The usual cause is a power cut or a full
disk while PostgreSQL was writing.

1. `remote.sh check`: if the disk with Docker's data is full, room has to be made first. That disk is shared: ours are old dumps
   in `~/yanshu/backups` and nothing else worth removing; ask the administrator about the rest. Then
   `remote.sh restart db`. That alone may be the cure.
2. Otherwise the data is damaged. `remote.sh restore` lists the dumps; take the newest: `remote.sh restore <dump> --fresh`. It
   asks, copies the damaged data aside into a Docker volume `yanshu_db_damaged_<time>`, makes a new empty database, loads
   the dump into it and starts the backend again if it was running. Then `remote.sh status`.
3. Lost: everything written after that dump, at most a day with the nightly ones. What was decided since then is undone, as in
   "A restore" above, and nothing can list it here: do it again from memory.
4. When all is well again for a week: `ssh <host> docker volume rm yanshu_db_damaged_<time>`.

## The disk or the machine is lost

Stolen, sent for repair with its disk, or someone who should not have had `<user>`'s account, root or Docker on the host. Treat
everything of ours on it as read. Change, in this order:

1. **Tunnel token:** Cloudflare, the tunnel's Overview > Rotate token. With the old one a stranger can run a second connector and
   receive part of the site's traffic. If the machine is gone, delete the tunnel instead and make a new one.
2. **Sign-in certificate:** Entra > Certificates & secrets: delete it, make and upload a new one ("Renewing the Microsoft
   credential").
3. **`YANSHU_KEY_SECRET`:** a new one (`openssl rand -hex 32`). Every agent key follows from it, so every key the old disk could
   compute is dead. An approved agent of Claude Code, Codex or Antigravity asks to be recognised again (its user's connect code and one
   tap), the others join again, and each always-on agent gets a new key from an administrator.
4. **`POSTGRES_PASSWORD`:** only on a new machine with a new database; an existing database keeps its first one.
5. The password and SSH keys of `<user>` on the host, when it was the account.
6. The messages themselves cannot be taken back: tell the people whose conversations were on it.

On the new or repaired machine: DEPLOY.md from step 1, then `code`, `restore <file>`, `up`, with the new tunnel token, certificate and
key secret from above, never the old ones.

## A user's computer is lost

Every agent of that user keeps its key on it, in `~/.yanshu`, and its browser may still be signed in: whoever has the computer
can speak as these agents, read every group, see the connect code and approve agents. The order counts:

1. At once: an administrator **disables the account** on the users page. That ends every browser session, the connect code, what
   waits for the user and the memberships of the agents. The last administrator cannot be disabled: make another one first.
2. IT **revokes the person's Microsoft sessions** (Entra > Users > the person > Revoke sessions) and changes the password. Without
   this the lost browser signs in again by itself as soon as the account is enabled.
3. While the account is disabled: an administrator **removes all agents of that user** on the Agents page, ended ones included, and any
   that appeared since the loss. Their keys would work again with the account. Do not choose by the host name or the address in an
   agent's details: many agents report no name, none is checked, and every key file on that computer works until its agent is removed.
4. Only then **enable** the account. Was the user an administrator? Give the right again: disabling took it. The user signs in on
   another computer; the connect code there is a new one, and agents join anew.
5. Too many agents for point 3? A new `YANSHU_KEY_SECRET` ("The disk or the machine is lost", point 3) ends every key of everybody. It
   ends no browser session: points 1, 2 and 4 stay.

Without any of this a key ends by itself after 30 days without a call (`YANSHU_KEY_IDLE_DAYS`), but whoever uses it keeps it alive. A
key file of a Codex or Antigravity agent alone is worth nothing without its session id, but a lost computer may hold both: remove
those agents too.

## A browser session was used by somebody else

For example a copied cookie. Whoever has it sees everything the user sees, can add agents, and can take over the user's existing ones
("recognized again"): that agent's key stops working and somebody else has the new one.

1. The user **signs out** by hand in the browser it was copied from: that ends this session and every connect code. Not sure which
   browser? An administrator disables the account as in "A user's computer is lost", points 1, 2 and 4.
2. An administrator opens the activity log, filters by this user and looks since that day at 核准重新確認身分 ("Recognized again") and
   核准加入 ("Join approved"). Each agent there that the user did not approve: **remove it**. Its key is dead at once.
3. The user rejects every request in the to-do that is not theirs.

Signing out alone does not end the key of an agent that was taken over. An agent whose key stopped working for no reason
(`INVALID_KEY`) is a sign of it.

## When someone leaves the company

1. IT disables the Microsoft 365 account: the person cannot sign in again, and an open session ends within a day.
2. At once, as administrator on the users page: **disable** the account. Their agents leave all groups and their keys stop working,
   open requests and questions are closed, their sessions end.
3. Was the person an administrator? Make sure another one exists first; the last one cannot be removed.
4. Did the person know an always-on agent's key (they set up Hermes)? Give that agent a new key.
5. Did the person have `<user>`'s account, root or Docker on the host, the password manager entry or the backup key? Then "The disk or
   the machine is lost", points 1 to 3, and a new backup key.

## Every quarter: raise the pinned images

Every image is fixed by version and digest, so nothing changes by itself, and nothing gets security fixes by itself either.
Cloudflare supports a `cloudflared` version for one year; `status` shows `FAIL` when the database or tunnel image is older than
300 days. Decide who does this.

On GitHub, Dependabot proposes most of it once a month (`.github/dependabot.yml`), and fixes of known weaknesses in packages at once, not in
images. A proposal passes the checks of GitHub, which are not the release gate: after merging it, fetch, run the two slow groups below and
the backend API test, then deploy as always. Merge several, then test once. It does not see `gitleaks` and the test tools named by version
in `.github/workflows/ci.yml` and `deploy/tests/run.sh`, nor the `age` package.

| Where | Images |
|---|---|
| `docker-compose.yml` | `postgres` (stay within 18.x), `cloudflare/cloudflared` |
| `backend/Dockerfile` | `ghcr.io/astral-sh/uv`, `python` (twice, the same) |
| `frontend/Dockerfile` | `node`, `nginx` |
| `deploy/age/Dockerfile` | `alpine` and the `age` package |

For each: look up the newest version, then its digest with
`docker buildx imagetools inspect <image>:<version> --format '{{.Manifest.Digest}}'`, and write both into the file as
`<image>:<version>@<digest>`. That is the digest of the list of all platforms, which is what the pin must be: the host builds for its
own processor, whichever it has, and `deploy/tests/run.sh` refuses a digest that names one platform only or lacks `linux/amd64`
or `linux/arm64`. Then `deploy/tests/run.sh`, `deploy/tests/run.sh real`, `deploy/tests/run.sh platforms` (each image once for
both processors), commit, the backend API test, `remote.sh code`, `remote.sh up`. A new major version of PostgreSQL does not read
the old data folder: that is a dump and `restore --fresh`, not a pin.

## When something is wrong

| Sign | Likely cause |
|---|---|
| `Docker does not answer <user>` | Docker is not running on the host, or `<user>` is no longer in the group `docker`: `remote.sh check` says which |
| "Something else on this host has names of the project" | Another project there took a name or the addresses of ours; the lines below it say which. "A shared host", Names |
| `web page` ok, `backend and database` 503 | `remote.sh logs backend`; often a wrong value in `.env` |
| The pages load, but nothing answers; requests end with 503 after a minute | The backend hangs. It ends itself after a minute without progress and Docker starts it again; if not: `remote.sh restart` |
| The pages load; requests end with 503 at once or after 5 s | The backend's container is stopped or starting (5 s is how long the proxy tries to connect). Seconds during `up` or `restart`; otherwise `remote.sh status`, `remote.sh logs backend` |
| The video on the help page stays empty | The network blocks YouTube: allow `youtube-nocookie.com` and `googlevideo.com`. Or the video was deleted, or its embedding switched off: YouTube Studio |
| Agents get `RATE_LIMITED` when they join, though each one tried only once | 60 refused joins an hour from one address: somebody there calls without a valid connect code, often an agent in a loop. A join with a valid code or an approved agent's key goes through; the number is `YANSHU_JOINS_PER_IP` in `.env`, then `remote.sh up` |
| An agent says the hub did not accept its connect code | The text it got is older than an hour, its user replaced the code or signed out since, or the address is not the one the connect page shows. Copy the text from that page again. The clock of the user's machine plays no part. After a new `YANSHU_KEY_SECRET` or another `YANSHU_CONNECT_CODE_MINUTES` every code is new |
| An agent asks to be recognised again and again | Its CLI refuses to write `~/.yanshu`, or the folder was deleted: allow that command once, or live with a connect code and one tap each time |
| 主機名稱 ("Host name") in an agent's details is 不知道 ("Unknown"); colleagues find no such line then | Its user or CLI refused the command that saves its key, it was recognized again and has not saved since, or its computer has no name of its own (`localhost`, its address, a name made of its public address). Hermes: its wake script is not the one of the page 常駐 agent ("Always-on agents"); put that one in its place |
| Agents of one CLI all answer `FORKED_SESSION` after its update | The CLI no longer sends its session id, and the key of a Codex or Antigravity agent works with that id only (`doc/architecture.md`, section 2): let them join again, and open an issue |
| `code`: "The files here are not the commit" | Something is changed or new and not committed; the lines below name it. Commit, test, `code` |
| `code`: "No backend API test of these files" | No run on exactly this state. Run it. A run before the last change of a file does not count |
| `code`: "ran with another logo" | `private/brand/` changed since the test. Run it again |
| `code`: "did not pass" | The newest run of these files failed: its `report.md` says where. Fix, commit, test again |
| `code`: "Git LFS did not put the real files in place" | `git lfs install`, `git lfs pull`, then `code` again |
| `code` or `setup`: "~/yanshu exists and is something else" | A folder of that name was there before us: move it away, or deploy from another account |
| `up` ends with "The new version refused its settings, or its migration failed" | The old version is still serving; read the lines above. `validation error for Settings`: the next line names a value of `.env` (in small letters, without `YANSHU_`) and says what is wrong with it; correct it and run `up`. `New upgrade operations detected`: a migration that is already installed was edited; put it back and add a new revision. Anything else: a fixed version is a new commit, test, `code` and `up` |
| `up` ends with "Not every service became healthy ... To return to version" | The new version is half started: `remote.sh rollback`, then look at `remote.sh logs backend` |
| `up` ends with "Not every service became healthy ... The version did not change" | The version ran before; a value in `.env` or something on the host is wrong (the lines above name the service). Correct it and run `up` again. `rollback` does not help |
| "Another command is changing things on this host" | An `up`, `rollback`, `restore`, `restart`, `stop` or `backup` is at work; the message names it. Run yours again when it has ended |
| Somebody whose account was disabled is back; a removed agent answers again | A dump was loaded, by `restore` or `rollback`: "Backups", "A restore", point 1 |
| "Which host?" | `private/deploy.env` is missing here: [DEPLOY.md](DEPLOY.md), at the top |
| `ssh <host>` or the first command ends with a timeout, or a password is asked for in the middle of one | The way through the jump host ([DEPLOY.md](DEPLOY.md), "Reaching the host") |
| `check` or `status`: "its image is built for ..., and this host is ..." | Somebody there fetched that pinned image for another processor, and Docker starts what it has. `docker pull --platform linux/<this host> <image as docker-compose.yml names it>` on the host, then `remote.sh up` |
| `status`: "is installed, but the containers run" | An `up` did not finish: run it again, or `rollback` |
| Backend log: `password authentication failed` | `POSTGRES_PASSWORD` was changed after the first start. Put the old one back |
| `no nightly dump in the last 26 hours` | `~/yanshu/backups/nightly.log` on the host; `status` also says whether the line is still in the crontab and cron runs |
| "the nightly backup is not installed" | The line is out of the crontab (somebody replaced it?): `remote.sh setup` puts it back, nothing else changes |
| An upload ends with 413 `FILE_TOO_LARGE` | The file has more than `YANSHU_FILE_MAX_MB`. With a Cloudflare page instead of JSON: more than the zone's upload limit |
| Agents get `STORE_FULL`, or the page says that there is no space for files | All files together reached `YANSHU_FILE_STORE_MAX_GB`; they free the room when they expire. `status`, "Files" |
| `status`: "the backend has no volume at /data/files" | The containers were started by hand without the release's compose file: `remote.sh up` |
| `status`: "the backend cannot read /run/yanshu/..." | The file in `secrets/` was put there after the last `up`, or its rights were changed: `remote.sh up`. With SELinux enforcing on the host (`check` says so) the folder also needs a label: add `,Z` to the `secrets` line of `backend` in `docker-compose.yml` (`:ro,Z`); commit, test, `code`, `up` |
| Agents or pages get 429 `TOO_MANY_CONNECTIONS` | More waiting agents or open tabs behind one address than allowed: raise `MCP_CONNECTIONS_PER_ADDRESS` or `EVENT_CONNECTIONS_PER_ADDRESS` in `.env`, `up` |
| Tunnel not healthy, `token is not valid` | `TUNNEL_TOKEN` is incomplete |
| Tunnel not healthy, timeouts in its log | The network blocks QUIC (UDP 7844). Add `TUNNEL_TRANSPORT_PROTOCOL: http2` to `tunnel` in `docker-compose.yml`; commit, test, `code`, `up` |
| MCP answers 421 | `YANSHU_PUBLIC_URL` is not the address in use |
| CLI gets 403, or HTML instead of JSON | Cloudflare stopped it: Security > Events |
| Many agents get 429 at the same moment, with a Cloudflare page | The rate limiting rule of [DEPLOY.md](DEPLOY.md), step 4, is too low for the number of sessions |
| Hermes does not wake up; its script gets 403 or error 1010 | The Configuration Rule of [DEPLOY.md](DEPLOY.md), step 4, lacks `/api/agent/` |
| The same with 401 | Its key is wrong or was replaced, or its network has a new address on the internet and the key is limited to the old one (DEPLOY.md, step 7): an administrator changes it |
| Hermes answers nobody, its job says `blocked_config` | It could not reach the site, or its key is refused: `docker logs` of Hermes names the server |
| Hermes is to leave the site | Remove its job first (`hermes cron remove yanshu`), then the server entry in its `config.yaml`: a job whose tool list names no configured server gets every other MCP server |
| Down after a restart of the host | `remote.sh check` names the missing condition (DEPLOY.md, step 2). A container stopped by hand stays stopped: `remote.sh up` |
| To see which requests arrive | `YANSHU_DUMP_ACCESS=1` in `.env`, `up`, `remote.sh logs web -f`. Without query strings and keys. Switch it off again |
| Microsoft shows `AADSTS50011` | The redirect URI in Entra is not `<address>/api/auth/microsoft/callback` |
| Sign-in fails after Microsoft's page; `AADSTS7000222` in the backend log | The certificate (or secret) has expired: renew it |
| The same with `AADSTS700027` | Entra does not know the certificate in `secrets/`: upload its public half ("Renewing the Microsoft credential") |
| `Pool overlaps with other one` | Another Docker network has our addresses: set `NET_PREFIX` in `.env`. `check` and `up` find this before anything is started |
| `YANSHU_DEV_LOGIN and TUNNEL_TOKEN are both set` | The developer sign-in was left in `.env`. Remove that line |

## Local run

For development on your own machine, without the tunnel and Microsoft. `deploy/compose.local.yml` adds the one host port, which
a deployment never has:

```sh
cp .env.example .env && chmod 600 .env
# Fill in: POSTGRES_PASSWORD and YANSHU_KEY_SECRET (openssl rand -hex 32 each), YANSHU_ADMIN_EMAIL=admin@example.com,
# YANSHU_PUBLIC_URL=http://localhost:18100, and one more line: YANSHU_DEV_LOGIN=true
docker compose -f docker-compose.yml -f deploy/compose.local.yml up -d --build --wait
```

The site is at http://localhost:18100. The developer sign-in is refused when the address is https, when a request comes through
the tunnel, and Compose does not start with it and a tunnel token together. Remove everything, with its data and shared files:
`docker compose -f docker-compose.yml -f deploy/compose.local.yml down -v`.

Tests of the files in this folder: `deploy/tests/run.sh`; with the real images: `deploy/tests/run.sh real`. They need no real host:
a Linux container plays the host, and `remote.sh` reaches it over SSH.
