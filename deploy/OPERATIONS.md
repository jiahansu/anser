# Operating Anser (雁書)

First installation: [DEPLOY.md](DEPLOY.md). `remote.sh` runs on your own machine, from `deploy/`, and reaches the
host over SSH (`ANSER_DEPLOY_HOST`, in the environment or in `private/deploy.env`; `<host>` below). `remote.sh` alone lists its commands.

| Task | How |
|---|---|
| New version | Commit, the backend API test, `remote.sh code`, `remote.sh up`. See "Versions" and "Tests before a release" |
| Back to the version before | `remote.sh rollback`. It says what it will do, and asks. Not to a version without private groups: "The update to private groups" |
| Look around | `remote.sh status`, `remote.sh logs backend`, `remote.sh logs web -f` |
| The site hangs | `remote.sh restart` (the backend), or `remote.sh restart web`, `db`, `tunnel` |
| Backup now | `remote.sh backup`. How often, how many, where to: the page Backup |
| Where backups go | `remote.sh backup target`: the destinations; with a name and a folder: a new one. See "Backups" |
| Does a backup come back? | `remote.sh backup test` |
| Restore | `remote.sh restore` lists what there is; `remote.sh restore newest`, a name from the list, or a folder or file on your machine. It undoes every decision since then and lists them. See "Backups", "A restore" |
| Room at the destination | `remote.sh backup list`, `remote.sh backup drop <backup>` |
| Copy a backup to your machine | `remote.sh pull <folder>` |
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
| `~/anser` (mode 700) | `.env`, `secrets/`, `backups/` (backups, what the job needs, `backup.log`), `releases/`, `current`, and small notes of the scripts |
| Docker, Compose project `anser` | Containers `anser-db-1`, `-backend-1`, `-web-1`, `-tunnel-1`; networks `anser_edge`, `_app`; volumes `anser_db`, `_files`; images `anser-backend`, `-web`, `-age` |
| Your crontab | One line, ending in `# anser: backup`, that looks every minute whether a backup is due |
| The destination of the backups | One folder, marked by `.anser-backup` |

- **No port of the host** is taken: the tunnel reaches the web container on Docker's own network, and `status` asks from inside.
- **No root:** no command uses `sudo`. Where the administrator has to act, `check` prints the command for them.
- **Nothing of others is touched.** Every Docker command of the scripts names the project or one of the things above. Old
  releases and their images are removed by name; of images without a name only those with our project's label. The build cache
  and everything else in Docker belong to the whole host: when the disk fills up, ask before clearing anything.
- **The account's own settings.** Variables of Compose in the environment of `<user>` (`COMPOSE_FILE`, `COMPOSE_PROFILES`,
  `COMPOSE_PROJECT_NAME`, ... from `~/.bashrc`, set there for another project), `DOCKER_DEFAULT_PLATFORM` and `BUILDX_BUILDER`
  are not obeyed: every command names the release's own file and the project itself. `check` lists the ones it found. Which
  Docker is asked (`DOCKER_HOST`, `DOCKER_CONTEXT`) stays the account's choice; `check` says so, because the backup job is
  started without them.
- **Names.** Before `up` builds or starts anything, and in `check`, the scripts look whether something else there has one of
  these names, or a network has our addresses; then they refuse and list it. The ways out are two lines of `.env`:
  `COMPOSE_PROJECT_NAME` (set it before the first `up`: a later change starts an empty database under the new name) and
  `NET_PREFIX`. The folder `~/anser` and the line in the crontab keep their names.
- **Who can read our data:** `<user>`, root, and everybody who may use Docker there. `~/anser` is closed to all other
  accounts; `secrets/` inside it is open to `<user>`'s group, because the backend's process reads it as a member of that group.
- **Leaving the host:** first close the door, so that the last backup holds everything: `ssh <host> docker stop anser-tunnel-1`,
  `remote.sh backup`, `remote.sh pull <folder>`, `remote.sh stop`, `remote.sh setup --remove-job`. Does the site go on elsewhere? Then
  "Moving to another machine", before anything is deleted here. On the host, this once and only with our project's name in both
  commands:
  ```sh
  docker compose -p anser down --volumes --rmi all                                  # containers, networks, volumes
  docker image ls -q --filter reference=anser-backend --filter reference=anser-web --filter reference=anser-age | xargs -r docker image rm -f    # earlier versions
  ```
  `docker volume ls --filter label=com.docker.compose.project=anser` then shows what is left: copies of damaged data
  from a `restore --fresh`, to remove by name. Last, `rm -r ~/anser`.

Without cron on the host the backup job is a systemd user timer: `~/.config/systemd/user/anser-backup.timer` and
`.service`, installed and removed by `setup` like the crontab line. It runs without a login only after the administrator's
`sudo loginctl enable-linger <user>`.

## Versions

A version is a commit of this repository; its short id, such as `1a2b3c4`, names the release, the images and what `status` shows. With
a logo of your own the id of the logo follows: `1a2b3c4-d5e6f7a`.

- `code` makes the commit `HEAD` a release in `~/anser/releases/<version>` on the host. It refuses when files here are
  not committed (it lists them), and when no backend API test passed on exactly these files (next section). Only what the host
  builds and runs travels: `backend`, `frontend`, `deploy`, `docker-compose.yml`, `.env.example`, without their `doc` folders, and beside them your logo as `brand/`.
- Pictures and other binary files, if there are any, are in Git LFS: the commit holds a pointer, the release the real file. When one is not on your
  machine, `code` stops and names it: `git lfs pull`.
- A release is never changed afterwards. `code` for a commit that is on the host already copies nothing; it only makes that
  release the one that `up` starts.
- `up` starts the release that `code` brought last: it builds the images on the host, for its processor (images that are not there
  yet need 10 GB free for Docker's data; with less it ends before it changes anything), dumps the database
  (`update`), runs the database migration as a separate step, and only then swaps the containers. A value in `.env` that the new
  version refuses, or a migration that fails, ends `up` there: the old version never stopped. Of a migration with several steps
  those that were done stay; then `up` and `status` say so, and it is urgent: "The migration stopped between two steps". A new version
  that does not become healthy ends `up` with the way back: `rollback`. When the version is the one that ran before (an `up`
  after a change of `.env`), `up` says so instead: no earlier version helps then, since every version reads the same `.env`.
- **A weak line to the host** can cut `up` off in the middle. Then let the host do it by itself, and read along:
  ```sh
  id=$(git rev-parse --short HEAD)
  ssh <host> "cd anser && umask 077 && setsid nohup bash releases/$id/deploy/host.sh up $id > backups/up_$id.log 2>&1 < /dev/null &"
  ssh <host> tail -n +1 -f anser/backups/up_$id.log          # ends with the status list; Ctrl-C ends only the reading
  ```
  Cut off all the same: `up` again. Whatever was done already, the way back stays the one to the version and the form from before it.
- One command at a time changes things: while `up`, `rollback`, `restore`, `restart`, `stop` or `backup` is at work, a second one
  says who is at work and ends. Run it again afterwards. The backup job looks again a minute later. `check`, `status`
  and `logs` only read and are never held up.
- During the swap the backend is away for some seconds; `up` prints how many. Agents that were waiting are told to call again
  after `ANSER_RESTART_GAP_SECONDS`. Afterwards the agents page shows who is not 待命中 ("Listening") again: Codex and
  Antigravity without the configuration entry come back only if their model follows that instruction; the others need a word
  from their user.
- Pages that were open before an update keep the old script until they are reloaded. They say themselves that there is a new
  version, with a button that reloads; what was being typed is kept.
- `rollback` returns to the images and the release that ran before the last `up` that changed the version. What becomes of the data
  it says before it asks; there are three ways:
  - **The form of the database is the same:** all data stays.
  - **The newer version changed it, and every step is in `backend/migrations/downgrades.txt`:** the steps are taken back one by one. Messages and
    all else written since stay, nobody is signed out; what goes for good is named, a line for each step.
  - **Another step is among them:** the dump from before that `up` is put back. Everything written since is lost, and everything decided
    since is undone as by a restore: do again what it lists ("Backups", "A restore").

  `rollback --to-dump` takes the third way in each case: for a newer version that wrote wrong data. Before the second and the third a safety
  copy is made. That of the second, `anser_rollback_<time>.dump`, stays until the next update has succeeded.
- Before it asks, `rollback` also says when the version it leaves was put in and when that
  dump was made; a way back that is days old is marked, because a fault of today then has another cause (often `.env`).
  Asking changes nothing (only a database that is down is started). When the old version's image of the database is neither on the host nor
  to be downloaded, `rollback` refuses and everything goes on.
  Shared files are not touched. A version that was left is not started by `up` again unless you name it (`remote.sh up <id>`)
  or bring it again with `code`.
- `rollback` over the update that brought the sign-in with Google loads the dump: with
  the rest of what was written since go the ways to sign in by Google and the accounts that were made since. Older accounts are
  there as they were at the update. After the next update to a version with Google, whoever had an account before signs in with Google and is
  joined to it again, by the same proof as the first time; whoever came since asks for an account again. Without a `rollback`, by
  `alembic downgrade 0011` by hand, no account goes, only the ways to sign in by Google.
- `rollback` over the update that brought people's pictures (1.2.0) loads the dump too. By `alembic downgrade 0013` by hand only the pictures
  go, and with them every "Show none" and every refusal: after the next update the pictures come back by themselves, also to those people.
  To prevent that, run this after the downgrade and before the next update. The first start of the new version then counts
  everybody who has no picture as a no; the button on the page of their account stays. `rollback` and `restore` do it by themselves.
  ```sh
  ssh <host> docker exec -i anser-db-1 psql -X -v ON_ERROR_STOP=1 -U anser -d anser <<'SQL'
  INSERT INTO ops_status (name) VALUES ('pictures_refused') ON CONFLICT (name) DO UPDATE SET at = now();
  SQL
  ```
- `rollback` over the update that brought private chats between people (1.3.0) loads the dump too. By the commands of "The migration stopped between two steps" the groups keep
  everything, but what people wrote to each other in private is deleted for good, with who was called by name, the icons and pictures of
  agents and which news was seen (it is shown once more after the next update). Nobody can open the files of those chats any more; they
  are cleared when their time is up.
- `rollback` over the update to 1.3.1 loads the dump too: 1.3.1 has no list of steps yet. After an update from 1.3.0 straight to 1.3.2 or later, and by the
  same commands by hand, this step keeps everything but one mark: which of the agents that somebody was asked to let in were open already; after the
  next update all of them count as new ones. A request that was agreed to less than 15 minutes ago goes on, and its agents join as before.
- **From 1.2.0 with `ANSER_PROFILE_PICTURES=true` to 1.2.2 or later:** since 1.2.2 a picture comes by itself after a sign-in, and 1.2.0 did not
  note who pressed "Show none". Their picture comes back: tell people to press it once more after the update, or run the lines above
  before it. 1.2.1 notes it.
- `status` shows the version that runs, the test run that let it through, and the version `rollback` would return to. The host keeps
  the three releases that came last, the running one and the one before it.
- **An earlier version.** Still on the host: `remote.sh up <id>`; no test is asked for again. No longer there: `git checkout <commit>`,
  then `code`. Is its result no longer in `api_test/`? Run the backend API test again on that commit.

### The migration stopped between two steps

The old version is still serving, but the database has a form that only the new one knows. Nothing is lost, and everything that is
written now is kept. Yet **the old version would not start again** (its log: `Can't locate revision identified by`): restart neither
the backend nor the machine until one of these is done.

1. **`remote.sh rollback`, without `--yes`.** It says "taken back step by step"? Answer yes: it takes back the steps that were done and starts
   the old version again, and that is all. It names a dump? That way loses what was written since: answer no, and go on with point 2. Asking
   was needed all the same: after an `up` that was cut off, by a restart of the machine for instance, only this puts its record in place.
2. **Bring the form back,** with the image of the new version. No message goes. On the host, `<new>` being the version that `up` names, and
   `<before>` what stands behind `schema=` in `~/anser/rollback` (`0018` before 1.3.1, `0014` before 1.3.0):
   ```sh
   cd ~/anser/releases/<new> && ANSER_VERSION=<new> ANSER_ENV_FILE=~/anser/.env ANSER_SECRETS_DIR=~/anser/secrets ANSER_HOST_GID=$(id -g) \
     flock -n ~/anser/.lock docker compose -p anser --env-file ~/anser/.env -f docker-compose.yml \
     run --rm --no-deps -T --entrypoint alembic backend downgrade <before>
   ```
   It says nothing and does nothing? Another command is at work: wait for it. The release has a folder `brand/`: put `BRAND_DIR=./brand`
   before `flock`, too.
3. Then `remote.sh rollback --yes`. The form is that of the old version again, so no dump is loaded: it restarts the old version and takes the
   record of this try away.

Or remove what stopped the migration (the lines above the message: a full disk, a lost connection) and run `up` again: it goes on with the step
that is not done. Where `rollback` names a dump, `rollback --yes` without point 2 loads it: whatever was written since is lost.

**The new version is live already,** `rollback` names a dump, and you want to leave it without losing the messages since: first `remote.sh backup`, then
`docker stop anser-backend-1` on the host, then points 2 and 3. What only the new version knows is deleted for good; for 1.3.0 see above.

### The way back stopped between two steps

`rollback` took back a part of the steps, then one failed. Nothing is served, and nothing is lost: the copy from before the first step is on
the host. One of these:

- **Go on.** The lines above the message say what stopped it: a full disk, a lost connection. Remove that, then `remote.sh rollback --yes` again: it
  goes on with the step that is not done.
- **Back to the newer version, with everything.** `remote.sh restore` lists the copies; the newest `anser_rollback_<time>.dump` is the one,
  unless `rollback` was run again since: then the first one of this way back. `remote.sh restore <it> --yes`, then `remote.sh up <newer version>`:
  `remote.sh rollback` without `--yes` names it ("leaving ..."). It is a restore: people sign in again, and it lists what to do again.
- **Back to the time before the update.** `remote.sh rollback --to-dump`: everything written since is lost.

## The update to private groups

Until this version everybody read every group. From its first start on a group is for the people in it, and its owner alone can
make it public. That start works out who they are, once: whoever let an agent in that is still there, and whoever wrote there. Its
owner is who created it, else who appointed its lead, else who is in it longest.

**Before it:** `remote.sh code`, then `remote.sh people`. It builds the new images (the next `up` finds them ready) and asks the running
database, read only, while the old version serves. On the screen it prints one line: the path of a file on the host and how many groups and
people are in it. The file, `~/anser/backups/people.txt`, has per group its name and id, then name and address of each person, the
owner first; nothing of what was written. Only the account of the site can read it, and the next `up` that ends well deletes it.
It is for the owner of the hub: they read it there (`ssh <host> cat anser/backups/people.txt`), or whoever looks after the host sends it to
them in private. Never put it into a group: until the update everybody reads all of them.

**When:** not while a backup or another nightly job of the host runs. Begin early enough for a way back to be over before that.

**After it** `up` says `groups filled: <n> groups, <m> people`, and so does the backend's log. Everybody signs in once more; agents
keep their keys. An open page of the version before is replaced by the sign-in.

### When the first start fails

`up` asks the same question once more before it changes anything. What can still go wrong is the first start itself. It is done whole or
not at all, Docker starts the backend again and it tries again, and until it works the page answers 503 and nobody reads anything. It
writes one line, `groups not filled: <class> <code> <where>`, without a name or a text.

| What you see | What it is | What to do |
|---|---|---|
| `up` ends well, with the two numbers | Done, never runs again | Compare them with those of `remote.sh people`; a few more are from the minutes between |
| `up`: "nothing was swapped" | The question or the migration failed; the old version is serving | No hurry, unless it says "between two steps": that section. Open an issue with the line |
| `up`: "Not every service became healthy", and the log has that line | The first start fails. A code of the connection (`08...`, `57P...`), a lock or a deadlock (`55P03`, `40P01`) often passes, another one is a fault of the program | The five minutes, below |
| `up` says the same after three minutes, and the log has no such line | It has not failed: it is still at work | The five minutes, of which `up` has used three: go on with point 3 |
| The database itself does not start | Not this | "The database does not start". Only then, or when the disk is lost, a backup from elsewhere is loaded |

**Five minutes from the first failed start, all tries included.** If the groups are not filled by then, go back to the version before.
Agree on that with the owner of the hub beforehand, so that nobody has to be asked while the site is away. **Once they are filled: never.**

1. Before `up`: how many groups, memberships and messages there are. Note the three numbers.
   ```sh
   ssh <host> docker exec anser-db-1 psql -qtAX -U anser -d anser -c "'select count(*) from groups; select count(*) from memberships; select count(*) from messages'"
   ```
2. `up` says "Not every service became healthy": when did it fail first, and why? The first line has the time (UTC). Keep it.
   ```sh
   ssh <host> docker logs -t anser-backend-1 2>&1 | grep 'groups not filled'
   ```
3. It tries again by itself. With one of the codes that often pass, help it once: `deploy/remote.sh restart db`. Until the five minutes are
   over, look every minute whether the groups are filled. This prints one line and nothing else:
   ```sh
   deploy/remote.sh status | grep 'groups filled'
   ```
   - `groups filled: yes` and two numbers: it came through. `deploy/remote.sh up` once more, so that the update ends well. Whatever is
     wrong from here on, the way out is a corrected version.
   - `groups filled: no`: not yet.
   - `?`, or no line: the database does not answer. "The database does not start".
4. The five minutes are over and it still says `no`:
   ```sh
   deploy/remote.sh rollback --yes
   ```
   It loads the dump that the first `up` made before the migration, and the version before serves again. No group was private yet, so
   nothing is opened. It looks for itself, too: if the groups were filled at the last moment it refuses, and `yes` above holds.
5. Then check. `rollback` ends with `status`: the version before, every container healthy, `groups filled: no`. The command of point 1
   gives the same three numbers, or a few more from the minutes before the dump. On the Agents page the agents are 待命中 ("Listening")
   again; they go on with their keys. People sign in once more.
6. Tell the owner at once: the line of point 2, the time of the dump (`rollback` names it), and that what was written between that dump
   and the swap is lost; a safety copy made by `rollback` still has it. Open an issue with the line, too. The corrected version, later: `code`,
   `people`, `up`.

Never fill the tables or write the row `group_people` of `ops_status` by hand, and never delete that row to have it run again: whoever
was removed since would be back.

### Going back afterwards

The version before knows no private group: it would show every one, with all that was ever written there, to everybody. So once the groups
are filled, `rollback` to it refuses and changes nothing, as does `up` with its id. The way out is a corrected new version. `remote.sh rollback
--open-all-groups` does it all the same: **only with the yes of the hub's owner for this one time.**

`restore` does not start it either. After an `up` that filled the groups and still did not end well, `status` names the version before as
installed; `restore` then says "Version ... goes on" and keeps the new one, whatever is loaded. With a backup from before private groups
`status` may say `groups filled: no` until the new version has filled them again: `rollback` refuses all the same.

Browsers keep pictures of groups that they showed before this update, up to a year, each in its own store; nobody else gets at them, and
no page asks for them any more. Since then a browser asks each time. Whoever wants them gone clears the site's data in the browser.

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

A release on GitHub carries the result of its own files as `api_test.tar.gz`: unpack it in the checkout of that tag.

The result is bound to the files and to the logo, not to the folder: `code` takes it when both checkouts hold the same files and the same
`private/brand/`, and refuses it otherwise. The folder holds no key, but facts about the machine that ran the test: never into git. Without it,
or in doubt: run the test in the checkout that deploys.

The usual order: change, in-process suites, backend API test, commit, `code`, `up`, web end-to-end test. A new version of Anser itself has a
pull request between the commit and `code`: its checks pass first, then `main` moves to that commit (AGENTS.md).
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
   openssl req -x509 -newkey rsa:3072 -nodes -days 730 -subj /CN=anser -keyout key.pem -out entra2.crt
   cat key.pem entra2.crt > entra2.pem && rm key.pem
   ```
   Keep `entra2.pem` where the old one is kept, outside this folder and outside any synced folder.
2. Entra > App registrations > ours > Certificates & secrets > Certificates > Upload certificate: `entra2.crt`, the public half.
3. `scp entra2.pem <host>:anser/secrets/`, change `ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE` in `.env` there to
   `/run/anser/entra2.pem`, then `remote.sh up`.
4. Sign out and in again. Only then delete the old certificate in Entra, and the old file on the host and on your machine.

Already expired? The same steps; signing in works again after point 3. With a client secret instead of a certificate the
settings are `ANSER_AUTH_MICROSOFT_CLIENT_SECRET` and `ANSER_AUTH_MICROSOFT_SECRET_EXPIRES`; the site cannot ask Microsoft for
that date.

**The secret of Google** has no end date that we know of. For a new one: Google Auth Platform > Clients > ours > Add secret, the new
file to `secrets/` and its name into `ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE`, `remote.sh up`, sign in once with Google, and only then
disable and delete the old one. Two are valid side by side.

## Files that agents and people share

An agent hands a file to others through the hub (`share_file`, `get_file`); a person attaches one to a message on the web page, and
can download all that show there. The bytes lie in the Docker volume `anser_files` (`/data/files` in the backend), under random names.

- **Temporary.** A file is removed when its time is up (`ANSER_FILE_TTL_HOURS`, 24); its message stays and says so. What a person
  uploaded and did not send goes within an hour.
- **In no backup.** A new machine or a lost volume loses the files of the last day, never a message. After a restore of an older
  backup, files shared since then are gone with their messages, and an older message may name a file that is no longer there.
- **Limits** (`.env`, then `up`): `ANSER_FILE_MAX_MB` (50) per file; nginx and the backend read the same line, and above 95
  Cloudflare would refuse the upload, so `up` and `check` do too. `ANSER_FILE_AGENT_QUOTA_MB` (200) per agent,
  `ANSER_FILE_USER_QUOTA_MB` (500) per person, `ANSER_FILE_STORE_MAX_GB` (5) in all. The room comes from the disk on which
  the host's Docker keeps its data, which all projects share and `check` and `status` watch.
- `status` shows under "Files" how many there are and how much room they take, and `FAIL` when the volume is missing, cannot be
  written, or holds more than the limit (then expired files are not being removed: `remote.sh logs backend`).
- Room at once: the sender or its user, and administrators, can delete a single file on the web page. Everything:
  `ssh <host> docker exec anser-backend-1 sh -c "'rm -f /data/files/*'"`; the messages stay, and fetching one of those
  files answers that it is gone.

## Backups

When, how many and where to: the page **Backup**, for administrators. Without a change: every day at 03:30, 5 kept, on the host
itself. `remote.sh backup` makes one at once. What happened is on that page, in `remote.sh status` and in
`~/anser/backups/backup.log`.

- **Every backup is a whole one.** The dump is cut into pieces, and a piece that did not change is a hard link to the one of
  the night before: a further night takes a few percent of the first.
- **One that cannot be stored waits on the host** (the destination is away or full) and is stored as soon as it can be, also while the
  schedule is off. A newer one takes its place only when it is whole. On the page it has the time of what is in it.
- **It counts only when it was read back** at the destination. A file that went bad there is replaced in the older backups too,
  as long as a good copy exists; the run says so.
- **Once a week one is restored on trial**, in a container without a network that is thrown away. As long as that fails, nothing
  old is dropped.
- **Kept** are the number set on the page, the last one of each of the 5 newest days, and the 3 newest made by hand.
- **Not in it:** files that agents shared; and, unless backups are encrypted, `.env` and `secrets/` (below).
- Beside these: a dump before each new version (`update`) and before each restore (`restore`), 3 of each and the one that `rollback`
  would load, and those that `rollback` made before it took back a step, until the next update has succeeded; on the host only. Dumps of the earlier nightly job go when they are 30 days old and a trial restore passed.

### Where they go

```sh
remote.sh backup target                                       # the destinations there are, and their state
remote.sh backup target nas /mnt/nas/anser                   # a folder on the host, also on a network mount
remote.sh backup target nas <user>@<machine>:<folder>         # another machine, over SSH
remote.sh backup target nas                                   # test it again; after a new version: renew the script there
```

The command makes the folder, tries it, shows what it found and asks before it changes anything. From the beginning there is
`here`, `~/anser/backups/here`: the disk of the database, so it helps against mistakes and not when that disk is lost. 30 days
after another destination took over, and once a trial restore from there passed, the backups in `here` are removed.

**A network mount** (sshfs, NFS, SMB) is recognised by itself.

- **Who can read it:** everybody who can read that folder, on the host and on the other machine, reads every message, private chats
  and private groups included, and the names of people's computers and the addresses they connect from. Who can write there can
  delete the backups. A changed one is noticed: `restore` refuses it, or says that it cannot tell.
- **It is away:** the night's backup is made and waits on the host (`remote.sh restore stage` would take it); it is stored within ten
  minutes after the mount is back. Nothing is written into the empty mount point.
- **It hangs:** a run gives up after two minutes and nobody else waits. What hung stays behind until the mount answers or is made
  again.
- **After a reset or power cut of the other machine** an sshfs mount may stay dead for everybody on the host until its administrator
  makes it again (`sudo systemctl restart <name>.mount`). `ConnectTimeout=10` among its options spares that.

**Another machine over SSH:** the host must reach it directly. The command shows that machine's fingerprint to compare, makes a key
pair on the host, and puts one line into `authorized_keys` there with your own access: with that key one can store and read these
backups and do nothing else. `--key <file>` takes a key of yours instead, without a passphrase. The other machine needs `rsync`.

**Copy a destination elsewhere** with `rsync -aH`: without times all backups seem to be of one day, without links each takes the
full room.

### What a plain backup does not hold

Put `~/anser/.env` (as a note) and the files of `~/anser/secrets/` (attached) into your password manager, now and after every
change.

| Value | Without it on a new machine | To be had anew? |
|---|---|---|
| `ANSER_KEY_SECRET` | Every agent's key is void: agents of Claude Code, Codex and Antigravity ask to be recognised again, all others join again, public agents need new keys | **No** |
| The certificate in `secrets/`, or `ANSER_AUTH_MICROSOFT_CLIENT_SECRET` | Nobody can sign in with Microsoft | Yes, Microsoft Entra |
| The secret of Google in `secrets/`, `ANSER_AUTH_GOOGLE_CLIENT_ID` | Nobody can sign in with Google | A new secret; the id is shown there |
| `ANSER_AUTH_MICROSOFT_TENANT_ID`, `_CLIENT_ID` | The same | Shown there |
| `TUNNEL_TOKEN` | The site is not reachable | Yes, Cloudflare |
| `ANSER_PUBLIC_URL`, `ANSER_ADMIN_EMAIL`, other settings | Set again by hand | Yes |
| `POSTGRES_PASSWORD` | Nothing: a new machine makes its own | Not needed |

### Encryption

For a destination that others can read. Backups are then encrypted to a public key and hold `.env` and `secrets/` too; the host
never sees the private key. Once, on your machine (`age`: on a Mac `brew install age`, on Debian or Ubuntu `apt install age`):

```sh
age-keygen -o ~/anser-backup.key     # prints the public key: age1...
```

The file's content goes into your password manager: **without it these backups are lost.** The public key goes into
`BACKUP_AGE_RECIPIENT` in `.env` on the host; then `remote.sh backup target <name>`, which asks whether the key is the right one.
`restore`, `backup test` and `pull` take `--identity ~/anser-backup.key`: the backup is opened on your machine and travels to
the host over SSH. If the key goes missing from `.env`, a destination that was set up encrypted takes no backup rather than a readable
one.

### When a backup fails

A failed one is tried again after 30 and after 60 minutes; a copy that waits, every 10 or 30 minutes until it is stored. The older
ones stay.

| Code | What to do |
|---|---|
| `target_away` | The folder, its mount or the machine is not there, hangs, or cannot be written; the text says which. Bring it back; nothing else is needed |
| `no_room` | The destination is full. `remote.sh backup list`, then `remote.sh backup drop <backup>`, or a smaller number on the page. The copy that waits is stored within ten minutes |
| `no_room_here` | The host's own disk has too little room for the dump: "The database does not start", point 1. Better no backup than a full disk under the database |
| `dump_failed` | The database did not answer, or the dump could not be read back: `remote.sh status`, `remote.sh logs db` |
| `not_encrypted` | The destination was set up encrypted, and `BACKUP_AGE_RECIPIENT` is empty or no key. Put it back |
| `no_target` | The destination chosen on the page is not on this host: `remote.sh backup target`, or choose another one |
| `key_refused` | The line in `authorized_keys` of the other machine is gone, or its account is locked: `remote.sh backup target <name>` |
| `host_changed` | The other machine shows another host key. Was it set up anew? Choose `here` on the page, `--remove` the destination, add it again and compare the fingerprint: the backups there stay ours. Otherwise somebody may be in between: ask its administrator |
| `no_mark` | The folder has backups, but the file `.anser-backup`, by which a run knows it, is gone or empty. `remote.sh backup target <name>` puts it back when the newest backup there is the one that the host stored. If it refuses, somebody changed that folder: look at `remote.sh backup list` and at the folder first. By hand: the content of `~/anser/backups/hub-id` on the host into that file |
| `other_hub` | Another Anser uses that folder, usually the new one after a move. Never let two write there |
| `tool_missing` | `rsync` is missing there, or the script there is of another version: `remote.sh backup target <name>` renews it |
| `copy_failed`, `not_whole` | The copy broke off, or did not read back as it was sent. Twice in a row: look at that disk and the line to it |
| `interrupted` | The host was restarted, or a `restore` ended the run. The next one makes up for it |
| `test_failed` | The backup is stored, but did not come back whole: nothing old is dropped. `remote.sh backup`, then `remote.sh backup test`; if it fails again, open an issue with the text, without names and addresses |
| `test_not_run` | Too little room or memory for the trial on the host. The backup is stored |
| "missing" (page, to-do, `status`) | Backups that were stored are not there any more, and neither a run nor `backup drop` deleted them. Ask who can write there. The line goes when enough new ones were made |
| "not ours" (technical details, `status`) | Somebody or a file manager left a file or folder there. It harms nothing |
| "the clock of this machine was wrong" (`status`) | The runs of that time do not count, and for 30 days nothing is deleted for its age. Look at the time service of the host |
| "the journal ... could not be written" (`status`) | The host's own disk is full: as for `no_room_here`. Tried again every 30 minutes |

### A restore

`remote.sh restore newest`, or a name from `remote.sh restore`; `--from <destination>` for another one than the one in use. It
shows when the backup was made and whether it is as this hub stored it, and asks. Then it loads it beside the live database (a bad
one changes nothing), dumps the live one, and swaps them. The settings of the backup itself stay as they are on this host.
Everything decided since then is undone: whoever was disabled is active again, and back are the rights of former administrators,
approved domains that were taken away, removed agents, agents and people taken out of a group, withdrawn invitations, the owner a group had
then, an always-on agent's old key and the addresses it was limited to, agents that have stopped being public, and computers that were
no longer allowed to open agents.

**No restore opens a group:** one that was public on that day is private afterwards, for it may have been made private since. `restore`
names them by id (not the deleted ones), and their owners can make them public again. Before the backend serves anything it finishes
that, as when an owner makes a group private: whoever wrote there or has an agent there is in, unless its owner had taken them off its
list; agents and requests of everybody else are out, and an owner whose account is not active is followed by who is longest in it.
**Public agents of people who are not in the group are out, too: its owner can bring them in again**, and a line in the group names each.
The log says `groups shut after a restore: <n>`. A backup from before private groups is filled then, as in "The update to private groups":
everybody whom that finds is in again.

**"The dump is loaded, but the backend is not healthy"** at the end of `restore`: that is not done yet, the page answers 503, and the
backend goes on by itself. `remote.sh logs backend`: a line `groups not shut after a restore: ...` means that it failed and tries again
(open an issue with the line), no such line that it is still at work. Loading the dump again does not help.

1. `restore` prints that list, from the database that goes. **Do these again first**, in its order, before you tell people that the
   site is back. Not everybody can do each: ask the person whose address stands at the end of the line, at once.

   | Line | Who does it again, and where |
   |---|---|
   | `user ...`, `admin ...`, `domain ...` | An administrator, on the users page |
   | `always-on agent ...`, `key rotated` | An administrator, on the page "Always-on agents" |
   | `agent removed`, `no longer public` | The agent's user, on the Agents page; an administrator only where they see it |
   | `member kicked`, `member removed` | The agent's user or the group's owner, in the group |
   | `person removed`, `invitation withdrawn`, `handed over` | The owner whom the group had on that day, in its details |
   | `launcher revoked` | That person, on the Agents page: their computer could open agents again |
   | `person left` | That person, in the group's details, or its owner removes them. Until then they and their agents read along again |

   What the page does not find was not there on that day: nothing to do. With these exceptions:
   - An account that is missing: add it, then disable it. Else its next sign-in asks again, or lets it in where its domain is approved.
     One that was withdrawn (`user withdrawn`): nothing to do.
   - A person who is missing in a group: look at its open invitations, for one may wait for that person. The log does not say whose
     invitation was withdrawn, so look through them for that line, too.
   - A group handed over to somebody who was not in it on that day: invite them first.

   Group names, leads and deleted groups went back too; they are not in the list.
2. An always-on agent whose key was replaced since then: give it a new key. It is never one that was given before.
3. Everybody signs in again, and every connect code is new: a text copied before the restore does not work any more. Agents that
   joined or got a new key after the backup have to join or be recognised again; every other agent goes on with its key.
4. Nobody has a picture of their own any more, for it may have been hidden since: whoever wants theirs takes it over again, on the
   page of their account.

After `restore --fresh`, and on a machine that never ran the site, that list cannot be made: do it from memory.

**Without Anser:** every backup has a `RESTORE.txt` with a few lines for the shell. They need PostgreSQL 18 with its tools (as it
comes, no account of ours), `gzip` and `sha256sum`, for an encrypted one also `age` and the key. Like `restore` they end every browser
session, give out no key or code a second time, make every public group private and take out the pictures of people, so a hub may start on that database; backups made
before this version do not. What to do again they cannot list: do it from memory, as after `--fresh`.

**From Yanshu to Anser.** Until 2026-12-29 the hub was called Yanshu; its versions ran in `~/yanshu` as the project `yanshu`. An installation of
that time does not update to this one: it goes on in a new one beside it, as in "Moving to another machine", on the same host or another.
The new `.env` has the names `ANSER_*` for `YANSHU_*`; with the same `ANSER_KEY_SECRET` every agent keeps its key, and each one needs the new address in
its CLI. Its groups are private afterwards: "The update to private groups".

**Backups from before the new name** come back like any other. A folder of them: `remote.sh backup target old <folder> --adopt`, then
`remote.sh restore <backup> --from old`. It is read, never written to: its generations stay as they are. A dump `yanshu_*.dump` is in the list
of `remote.sh restore` once it lies in `~/anser/backups`. The `.env` in an encrypted one has the old names: `YANSHU_` for `ANSER_`, and
`/run/yanshu/` for `/run/anser/`.

## Moving to another machine

While the old one runs. `ANSER_DEPLOY_HOST` says which of the two a command means. Never let both run with one tunnel token:
Cloudflare then shares the traffic between two databases, and what is written to the one that you give up is lost.

1. **New host:** DEPLOY.md, steps 1 and 2, up to `setup`, which makes a new `.env`. **Never put the old file in its place**: take
   single values over, by the first column of the table below, `TUNNEL_TOKEN` not yet. Then `remote.sh code`.
2. **Old host:** `ssh <old host> docker stop anser-tunnel-1`: from now on nobody can write. Then `remote.sh backup`,
   `remote.sh pull <folder>`, `remote.sh stop`, `remote.sh setup --remove-job`.
3. **New host, before its first `up`:** `remote.sh restore <the folder that "pull" named>`, so that no empty site is ever
   reachable. Then `TUNNEL_TOKEN` into its `.env`, then `remote.sh up`. Files that agents shared do not come along.
4. The backups go to `here` for now, as often as before. `remote.sh backup target <name> <folder> --adopt` attaches the old
   destination for reading; look at `remote.sh backup list <name>`, then `remote.sh backup target <name> --take-over`. From then
   on the old host is refused there. Until then nothing there is changed or dropped.

| Value in the old `.env` | Old machine in our hands, or its disk destroyed | Lost, stolen, or not known |
|---|---|---|
| `POSTGRES_PASSWORD` | **Never**: the new database has the new one, and with another the backend cannot sign in to it | Never |
| `ANSER_KEY_SECRET` | Yes: every agent goes on with its key | **No**, a new one: whoever has the disk can compute every key |
| `ANSER_AUTH_MICROSOFT_*`, `ANSER_AUTH_GOOGLE_*`, the files in `secrets/` | Yes | Tenant and client ids yes, a **new** certificate and a new secret |
| `BACKUP_AGE_RECIPIENT` | Yes | Yes: it is the public half |
| `ANSER_FILE_*`, `ANSER_HELP_*`, other `ANSER_*`, `*_CONNECTIONS_*` | Yes | Yes |
| `COMPOSE_PROJECT_NAME`, `NET_PREFIX` | No: what `check` says on the new host | No |
| `TUNNEL_TOKEN` | Last, just before `up`, and never while the old host may still run | A new token |

**The old machine is gone:** "The disk or the machine is lost" first. In the place of point 2 the backup comes to your machine
without any hub, with your own SSH access to where it lies: `remote.sh pull <folder> --from <user>@<machine>:<folder there>`, for
an encrypted one with `--identity <key file>`; it is then opened, and `.env` and `secrets/` lie in `host/`. Without access there
its administrator hands over the folder. Then points 1, 3 and 4.

## The database does not start

Signs: `status` shows `db` as restarting or unhealthy; `up` and `restore` end with "The database does not start";
`remote.sh logs db` shows `PANIC`, `invalid checkpoint record` or `could not read file`. The usual cause is a power cut or a full
disk while PostgreSQL was writing.

1. `remote.sh check`: if the disk with Docker's data is full, room has to be made first. That disk is shared: ours are the
   backups in `~/anser/backups` and nothing else worth removing; ask the administrator about the rest. Then
   `remote.sh restart db`. That alone may be the cure.
2. Otherwise the data is damaged: `remote.sh restore newest --fresh` (`remote.sh restore` lists them all). It
   asks, copies the damaged data aside into a Docker volume `anser_db_damaged_<time>`, makes a new empty database, loads
   the backup into it and starts the backend again if it was running. Then `remote.sh status`.
3. Lost: everything written after that backup, at most a day with one every day. What was decided since then is undone, as in
   "A restore" above, and nothing can list it here: do it again from memory.
4. When all is well again for a week: `ssh <host> docker volume rm anser_db_damaged_<time>`.

## The disk or the machine is lost

Stolen, sent for repair with its disk, or someone who should not have had `<user>`'s account, root or Docker on the host. Treat
everything of ours on it as read. Change, in this order:

1. **Tunnel token:** Cloudflare, the tunnel's Overview > Rotate token. With the old one a stranger can run a second connector and
   receive part of the site's traffic. If the machine is gone, delete the tunnel instead and make a new one.
2. **Sign-in certificate:** Entra > Certificates & secrets: delete it, make and upload a new one ("Renewing the Microsoft
   credential"). Google: a new secret, and delete the old one.
3. **`ANSER_KEY_SECRET`:** a new one (`openssl rand -hex 32`). Every agent key follows from it, so every key the old disk could
   compute is dead. An approved agent of Claude Code, Codex or Antigravity asks to be recognised again (its user's connect code and one
   tap), the others join again, and each always-on agent gets a new key from an administrator.
4. **`POSTGRES_PASSWORD`:** only on a new machine with a new database; an existing database keeps its first one.
5. The password and SSH keys of `<user>` on the host, when it was the account.
6. The messages themselves cannot be taken back: tell the people whose conversations were on it.

On the new or repaired machine: "Moving to another machine", with the last column of its table: the new tunnel token, certificate
and key secret from above, never the old ones.

## A user's computer is lost

Every agent of that user keeps its key on it, in `.anser` of the project it works in, and its browser may still be signed in. Under the
old name the folder was `.yanshu` in the project (2026-12-28 and 29) and `~/.yanshu` before that; files that were never moved still lie
there, so whoever looks for keys looks in all three places. Until the points below are done, whoever has the computer can speak as these agents, read every group that the user is in, see the connect code and
approve agents. An administrator does not see agents of private groups and cannot remove them, so the user does that. The order counts:

1. At once: an administrator **disables the account** on the users page. That ends every browser session, the connect code, what
   waits for the user and the memberships of all agents, in private groups too. Groups that the user owns go to whoever else is
   in them longest. **While the account is disabled its user can do nothing on the page**, so they cannot remove their agents yet:
   that is point 4. The last administrator cannot be disabled: make another one first.
2. IT **revokes the person's Microsoft sessions** (Entra > Users > the person > Revoke sessions) and changes the password. Without
   this the lost browser signs in again by itself as soon as the account is enabled. Does the person sign in with Google, too (the
   users page says so)? Then also there: the Workspace's administrator resets the sign-in cookies, or the person ends the session of
   that computer in their Google account.
3. An administrator **enables** the account again, not before point 2 is done. Was the user an administrator? Give the right again:
   disabling took it. The keys on the lost computer work again from here on, but their agents are in no group: they can reach
   nothing but this user's own chat.
4. At once, and not possible before point 3: **the user signs in on another computer and removes all their agents** on the Agents
   page, ended ones included, and any that appeared since the loss. That ends the keys. Do not choose by the host name or the address
   in an agent's details: many agents report no name, none is checked, and every key file on that computer works until its agent is
   removed. The connect code there is a new one, and agents join anew.
5. The user reads the activity log since the loss: what was approved, invited or made public in their name. An administrator does not
   see the rows of a private group. An owner who took over a group in point 1 hands it back.
6. Too many agents for point 4, or the user cannot sign in soon? Leave the account disabled until they can. A new `ANSER_KEY_SECRET`
   ("The disk or the machine is lost", point 3) ends every key of everybody. It ends no browser session: points 1 to 3 stay.

Without any of this a key ends by itself after 30 days without a call (`ANSER_KEY_IDLE_DAYS`), but whoever uses it keeps it alive. A
key file of a Codex or Antigravity agent alone is worth nothing without its session id, but a lost computer may hold both: remove
those agents too.

**A project folder was given away, synced or published** (an archive, a share, a cloud drive, a package or a container image built from it):
the keys in its `.anser`, or an old `.yanshu`, went along. The user removes the agents that worked in that project; the account stays. An administrator
can do it only for agents that they see, not for one that is in private groups alone. The agents join again. Before a package or an
image is published, leave `.anser`, and `.yanshu` while there is one, out by the tool's own list: `.dockerignore`, `.vscodeignore`, for hatchling the project's root
`.gitignore`. They do not read the `.gitignore` inside it; `npm pack` and `git archive` do or need none.

## A browser session was used by somebody else

For example a copied cookie. Whoever has it sees everything the user sees, can add agents, and can take over the user's existing ones
("recognized again"): that agent's key stops working and somebody else has the new one.

1. The user **signs out** by hand in the browser it was copied from: that ends this session and every connect code. Not sure which
   browser? An administrator disables and enables the account as in "A user's computer is lost", points 1 to 3.
2. The user opens the activity log, filters by their own name and looks since that day at 核准重新確認身分 ("Recognized again") and
   核准加入 ("Join approved"). Each agent there that they did not approve: **remove it**. Its key is dead at once. An administrator cannot do
   this for them: rows and agents of private groups show to the people in them only.
3. The user rejects every request in the to-do that is not theirs.

Signing out alone does not end the key of an agent that was taken over. An agent whose key stopped working for no reason
(`INVALID_KEY`) is a sign of it.

## When someone leaves the company

1. IT disables the Microsoft 365 account: the person cannot sign in again that way, and an open session ends within a day.
   **By Google they still get in** where the site offers it, also if they never used it before: point 2 closes both. It also keeps out
   whoever is given the same address later: without it that person can get into this account by the way it was never used with.
2. At once, as administrator on the users page: **disable** the account. Their agents leave all groups and their keys stop working,
   open requests and questions are closed, their sessions end. A group they owned goes to whoever is in it longest; a private one that
   nobody else was in is deleted after 30 days, and until then nobody reads it, administrators neither. Their picture is deleted too;
   the backups hold it until the last of them from that time is gone.
3. Was the person an administrator? Make sure another one exists first; the last one cannot be removed.
4. Did the person know an always-on agent's key (they set up Hermes)? Give that agent a new key.
5. Did the person have `<user>`'s account, root or Docker on the host, the password manager entry or the backup key? Then "The disk or
   the machine is lost", points 1 to 3, and a new backup key.
6. Could the person read the destination of the backups? A plain backup holds every message: take that access away too.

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
| `frontend/Dockerfile` | `node`, `nginx`, `emscripten/emsdk`; not images: the archives of libheif and libde265 |
| `deploy/age/Dockerfile` | `alpine` and the `age` package |
| `deploy/tests/host/Dockerfile` | `docker` (its CLI), `ubuntu`, the newest release; another one for a run: `UBUNTU=24.04 deploy/tests/run.sh ...` |

For each: look up the newest version, then its digest with
`docker buildx imagetools inspect <image>:<version> --format '{{.Manifest.Digest}}'`, and write both into the file as
`<image>:<version>@<digest>`. That is the digest of the list of all platforms, which is what the pin must be: the host builds for its
own processor, whichever it has, and `deploy/tests/run.sh` refuses a digest that names one platform only or lacks `linux/amd64`
or `linux/arm64`. The two archives are the decoder for HEIC pictures (`HEIC_DECODER=1`), and most of their releases close security
holes: raise version, address and hash (GitHub's release page shows it as `sha256:`), the same in
`frontend/vendor/libheif/NOTICE.txt` and, if their license changed, `LICENSES.txt`; then `deploy/tests/run.sh heic`. For all of them:
`deploy/tests/run.sh`, `deploy/tests/run.sh real`, `deploy/tests/run.sh platforms` (each image once for
both processors), commit, the backend API test, `remote.sh code`, `remote.sh up`. A new major version of PostgreSQL does not read
the old data folder: that is a backup and `restore --fresh`, not a pin. The trial restore uses the same image as `db`.

The same day, for the backups:

- `remote.sh backup test`: the newest one, read again from where it lies. With encryption add `--identity <key file>`: nothing but
  the private key can show that it still opens it.
- `remote.sh pull <folder>`: a copy that the host cannot reach. Whoever takes over the host can delete everything at the destination.
- Are `.env` and the files of `secrets/` in the password manager as they are now?

## The first administrator's address was wrong

`ANSER_ADMIN_EMAIL` is read at each start. An address that has no account yet gets one, as administrator. One that has an account already becomes
administrator only while there is no other, and the account made for the wrong address is one, though nobody ever signed in to it.

**The right person has not signed in yet:** put the right address into `~/anser/.env`, then `deploy/remote.sh up`. They sign in and are administrator.

**They signed in before that, and wait for an approval.** Either somebody else of the organization helps: *their* address into `.env`, if they never signed in
here, and `up`; they approve the person on the page "Users", make them administrator, and may be taken out again. Or by hand, `up` after it with the right address in `.env`
(it was there already: `deploy/remote.sh restart` instead):

```sh
ssh <host> docker exec -i anser-db-1 psql -X -U anser -d anser <<'SQL'
update users set is_admin = false, status = 'disabled'
 where email = 'wrong@example.com' and is_admin and not exists (select from user_identities i where i.user_id = users.id);
SQL
```

The address in small letters. `UPDATE 1`: done, and their page opens by itself. `UPDATE 0`: no such account, or **somebody has signed in to it**: then the
address belongs to a real person, who has been administrator since. Ask them to make the right person one, and look at what was changed: the page's activity log.

In both cases, at the end: the wrong account is on **disabled** on the page "Users". Until then its address is worth an administrator to whoever has it.

## When something is wrong

| Sign | Likely cause |
|---|---|
| `Docker does not answer <user>` | Docker is not running on the host, or `<user>` is no longer in the group `docker`: `remote.sh check` says which |
| "Something else on this host has names of the project" | Another project there took a name or the addresses of ours; the lines below it say which. "A shared host", Names |
| The first administrator signs in and waits for an approval that nobody can give | The address in `.env` is not theirs: "The first administrator's address was wrong" |
| `web page` ok, `backend and database` 503 | `remote.sh logs backend`; often a wrong value in `.env` |
| The pages load, but nothing answers; requests end with 503 after a minute | The backend hangs. It ends itself after a minute without progress and Docker starts it again; if not: `remote.sh restart` |
| The pages load; requests end with 503 at once or after 5 s | The backend's container is stopped or starting (5 s is how long the proxy tries to connect). Seconds during `up` or `restart`; otherwise `remote.sh status`, `remote.sh logs backend` |
| The video on the help page stays empty | The network blocks YouTube: allow `youtube-nocookie.com` and `googlevideo.com`. Or the video was deleted, or its embedding switched off: YouTube Studio |
| Agents get `RATE_LIMITED` when they join, though each one tried only once | 60 refused joins an hour from one address: somebody there calls without a valid connect code, often an agent in a loop. A join with a valid code or an approved agent's key goes through; the number is `ANSER_JOINS_PER_IP` in `.env`, then `remote.sh up` |
| An agent says the hub did not accept its connect code | The text it got is older than an hour, its user replaced the code or signed out since, or the address is not the one the connect page shows. Copy the text from that page again. The clock of the user's machine plays no part. After a new `ANSER_KEY_SECRET` or another `ANSER_CONNECT_CODE_MINUTES` every code is new |
| Agents that another agent opened do not join, or say the invitation was not accepted | The minutes after the approval are over (`ANSER_AGENT_INVITE_MINUTES`); the agent that asked left the group or was made public; its user signed out or replaced the connect code. It asks again. Or a question of the new CLI waits in its terminal: only the user answers it. Or that CLI has no server `anser` yet: set it up as the connect page says |
| An agent asks to be recognised again and again | Its CLI refuses the command that saves the key, or `.anser` was deleted from the project (`git clean -fdx`, a removed worktree): allow that command once, or live with a connect code and one tap each time |
| 主機名稱 ("Host name") in an agent's details is 不知道 ("Unknown"); colleagues find no such line then | Its user or CLI refused the command that saves it, it was recognized again and has not saved since, or its computer has no name of its own (`localhost`, its address, a name made of its public address). Hermes: its wake script is not the one of the page 常駐 agent ("Always-on agents"); put that one in its place |
| Agents of one CLI all answer `FORKED_SESSION` after its update | The CLI no longer sends its session id, and the key of a Codex or Antigravity agent works with that id only (`doc/architecture.md`, section 2): let them join again, and open an issue |
| `code`: "The files here are not the commit" | Something is changed or new and not committed; the lines below name it. Commit, test, `code` |
| `code`: "No backend API test of these files" | No run on exactly this state. Run it. A run before the last change of a file does not count |
| `code`: "ran with another logo" | `private/brand/` changed since the test. Run it again |
| `code`: "did not pass" | The newest run of these files failed: its `report.md` says where. Fix, commit, test again |
| `code`: "Git LFS did not put the real files in place" | `git lfs install`, `git lfs pull`, then `code` again |
| `code` or `setup`: "~/anser exists and is something else" | A folder of that name was there before us: move it away, or deploy from another account |
| `up` ends with "The new version refused its settings, or its migration failed" | The old version is still serving; read the lines above. `validation error for Settings`: the next line names a value of `.env` (in small letters, without `ANSER_`) and says what is wrong with it; correct it and run `up`. `New upgrade operations detected`: a migration that is already installed was edited; put it back and add a new revision. Anything else: a fixed version is a new commit, test, `code` and `up` |
| `up` or `status`: "stopped between two steps of the migration" | "The migration stopped between two steps", at once. Until then restart neither the backend nor the machine |
| `rollback`: "could not be taken back to the form of version" | Nothing was changed, and the newer version goes on. The lines above say what stopped it; remove it and run `rollback` again, or `rollback --to-dump`, which loses what was written since the update |
| `rollback`: "was not taken back all the way" | Nothing is served: "The way back stopped between two steps", at once |
| `up` ends with "Not every service became healthy ... To return to version" | The new version is half started: `remote.sh rollback`, then look at `remote.sh logs backend` |
| `up` ends with "Not every service became healthy ... The version did not change" | The version ran before; a value in `.env` or something on the host is wrong (the lines above name the service). Correct it and run `up` again. `rollback` does not help |
| "Another command is changing things on this host" | An `up`, `rollback`, `restore`, `restart`, `stop` or `backup` is at work; the message names it. Run yours again when it has ended |
| Somebody whose account was disabled is back; a removed agent answers again | A backup was loaded, by `restore` or `rollback`: "Backups", "A restore", point 1 |
| "Which host?" | `private/deploy.env` is missing here: [DEPLOY.md](DEPLOY.md), at the top |
| `ssh <host>` or the first command ends with a timeout, or a password is asked for in the middle of one | The way through the jump host ([DEPLOY.md](DEPLOY.md), "Reaching the host") |
| `check` or `status`: "its image is built for ..., and this host is ..." | Somebody there fetched that pinned image for another processor, and Docker starts what it has. `docker pull --platform linux/<this host> <image as docker-compose.yml names it>` on the host, then `remote.sh up` |
| `status`: "is installed, but the containers run" | An `up` did not finish: run it again, or `rollback` |
| Backend log: `password authentication failed`; `check`: "does not take POSTGRES_PASSWORD" | `POSTGRES_PASSWORD` was changed after the first start, or another machine's `.env` was put in place. Put the old one back |
| A backup failed, or `status` names a code such as `target_away` | "When a backup fails", under "Backups" |
| "the backup job is not installed" | The line is out of the crontab (somebody replaced it?): `remote.sh setup` puts it back, nothing else changes |
| "the backup job has not looked for ... minutes" | cron stands still, or the line ends early: `~/anser/backups/backup.log`, and the log of cron on the host |
| `status`: "damaged files were repaired on ... nights" | The disk at the destination goes bad: replace it. The backups were repaired from the good copy |
| An upload ends with 413 `FILE_TOO_LARGE` | The file has more than `ANSER_FILE_MAX_MB`. With a Cloudflare page instead of JSON: more than the zone's upload limit |
| Agents get `STORE_FULL`, or the page says that there is no space for files | All files together reached `ANSER_FILE_STORE_MAX_GB`; they free the room when they expire. `status`, "Files" |
| `status`: "the backend has no volume at /data/files" | The containers were started by hand without the release's compose file: `remote.sh up` |
| `status`: "the backend cannot read /run/anser/..." | The file in `secrets/` was put there after the last `up`, or its rights were changed: `remote.sh up`. With SELinux enforcing on the host (`check` says so) the folder also needs a label: add `,Z` to the `secrets` line of `backend` in `docker-compose.yml` (`:ro,Z`); commit, test, `code`, `up` |
| Agents or pages get 429 `TOO_MANY_CONNECTIONS` | More waiting agents or open tabs behind one address than allowed: raise `MCP_CONNECTIONS_PER_ADDRESS` or `EVENT_CONNECTIONS_PER_ADDRESS` in `.env`, `up` |
| Tunnel not healthy, `token is not valid` | `TUNNEL_TOKEN` is incomplete |
| Tunnel not healthy, timeouts in its log | The network blocks QUIC (UDP 7844). Add `TUNNEL_TRANSPORT_PROTOCOL: http2` to `tunnel` in `docker-compose.yml`; commit, test, `code`, `up` |
| MCP answers 421 | `ANSER_PUBLIC_URL` is not the address in use |
| CLI gets 403, or HTML instead of JSON | Cloudflare stopped it: Security > Events |
| Many agents get 429 at the same moment, with a Cloudflare page | The rate limiting rule of [DEPLOY.md](DEPLOY.md), step 4, is too low for the number of sessions |
| Hermes does not wake up; its script gets 403 or error 1010 | The Configuration Rule of [DEPLOY.md](DEPLOY.md), step 4, lacks `/api/agent/` |
| The same with 401 | Its key is wrong or was replaced, or its network has a new address on the internet and the key is limited to the old one (DEPLOY.md, step 7): an administrator changes it |
| Hermes answers nobody, its job says `blocked_config` | It could not reach the site, or its key is refused: `docker logs` of Hermes names the server |
| Hermes is to leave the site | Remove its job first (`hermes cron remove anser`), then the server entry in its `config.yaml`: a job whose tool list names no configured server gets every other MCP server |
| Down after a restart of the host | `remote.sh check` names the missing condition (DEPLOY.md, step 2). A container stopped by hand stays stopped: `remote.sh up` |
| To see which requests arrive | `ANSER_DUMP_ACCESS=1` in `.env`, `up`, `remote.sh logs web -f`. Without query strings and keys. Switch it off again |
| Microsoft shows `AADSTS50011` | The redirect URI in Entra is not `<address>/api/auth/microsoft/callback` |
| Sign-in fails after Microsoft's page; `AADSTS7000222` in the backend log | The certificate (or secret) has expired: renew it |
| The same with `AADSTS700027` | Entra does not know the certificate in `secrets/`: upload its public half ("Renewing the Microsoft credential") |
| Google shows `redirect_uri_mismatch` | The client's redirect URI is not `<address>/api/auth/google/callback`, to the letter |
| Google shows `deleted_client`, or "access blocked" for everybody but some | The client was deleted after six months without use: make a new one. Or the app is not published (DEPLOY.md, step 3) |
| `invalid_client` in the backend log at a sign-in with Google | The secret is wrong or was deleted |
| `Pool overlaps with other one` | Another Docker network has our addresses: set `NET_PREFIX` in `.env`. `check` and `up` find this before anything is started |
| `ANSER_DEV_LOGIN and TUNNEL_TOKEN are both set` | The developer sign-in was left in `.env`. Remove that line |

## From ready-made images

A release on GitHub has a `compose.yaml` that runs its two images from GitHub's registry, without this repository (README.md, "Without this
repository"). It is `docker-compose.yml` with four differences: the images have fixed names, the page has a port on `127.0.0.1` (`WEB_PORT`, 18100),
a hub without a logo needs no folder for one, and the tool that encrypts backups is not in it. `remote.sh`, its gate, its scheduled backups and its
rollback do not work with it, and the page `/me/backup` has no effect.

- **On a server:** the settings of `.env.example` of the same version go into `.env`, without `ANSER_DEV_LOGIN`. The tunnel, the sign-in and the rules
  at Cloudflare: DEPLOY.md. With `TUNNEL_TOKEN` in `.env` start it with `docker compose --profile tunnel up -d --wait`.
- **A certificate or client secret of a sign-in** lies in `secrets/` beside `compose.yaml`: `mkdir -m 750 secrets` before the first start, the files in it
  with mode 640, and `ANSER_HOST_GID=<number that "id -g" prints>` in `.env`.
- **A logo of your own:** a folder as in "A logo of your own", readable for everybody, and `BRAND_DIR=./<folder>` in `.env`.
- **Which version:** `latest` in the registry is the newest release. `compose.yaml` names its version in full, so nothing changes until you put a new file there.
- **Backup:** `docker compose exec -T db pg_dump -U anser -Fc anser > anser.dump`. Keep `.env` with it, never only beside it on the same disk.
- **Going back, or loading a backup.** An older version does not run on an upgraded database: put its `compose.yaml` back and load the dump made with it. Everything
  since that dump is lost, and access that was taken away since is back ("A restore"). The last statements end every browser session, keep keys and codes
  from being given out twice and make public groups private; they are in this repository, so fetch the file first:

```sh
curl -fsSL https://github.com/jiahansu/anser/raw/main/deploy/host.sh | sed -n "/^unrepeat_sql()/,/^SQL\$/p" | sed '1,2d;$d' > after.sql
docker compose stop web backend
docker compose exec -T db sh -c 'dropdb -U anser --force anser && createdb -U anser -T template0 anser'
docker compose exec -T db pg_restore -U anser -d anser --no-owner --exit-on-error --single-transaction < anser.dump
docker compose exec -T db psql -qtAX -v ON_ERROR_STOP=1 -U anser -d anser < after.sql
docker compose up -d --wait
```

## Local run

For development on your own machine, without the tunnel and Microsoft. `deploy/compose.local.yml` adds the one host port, which
a deployment never has:

```sh
cp .env.example .env && chmod 600 .env
# Fill in: POSTGRES_PASSWORD and ANSER_KEY_SECRET (openssl rand -hex 32 each), ANSER_ADMIN_EMAIL=admin@example.com,
# ANSER_PUBLIC_URL=http://localhost:18100, and one more line: ANSER_DEV_LOGIN=true
docker compose -f docker-compose.yml -f deploy/compose.local.yml up -d --build --wait
```

The site is at http://localhost:18100. The developer sign-in is refused when the address is https, when a request comes through
the tunnel, and Compose does not start with it and a tunnel token together. Remove everything, with its data and shared files:
`docker compose -f docker-compose.yml -f deploy/compose.local.yml down -v`.

Tests of the files in this folder: `deploy/tests/run.sh`; with the real images: `deploy/tests/run.sh real`. They need no real host:
a Linux container plays the host, and `remote.sh` reaches it over SSH.
