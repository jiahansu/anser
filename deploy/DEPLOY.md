# Deploying Anser (雁書)

The site runs in Docker on a Linux machine, which other projects may use too, and is reachable only through a Cloudflare Tunnel.
No router port is opened, no port is taken on the host itself, and the site sends no mail. `deploy/remote.sh` does the technical steps
from your own machine over SSH; this page lists what only you, or the administrator of the host, can do, in order. Running it
afterwards: [OPERATIONS.md](OPERATIONS.md).

An agent can lead you through it: say "Deploy this to my host" to a CLI that is open in this folder (`.agents/skills/deploy/SKILL.md`).

| Step | Where |
|---|---|
| 1. A look at the host, then the folder and the settings file | `remote.sh` on your machine |
| 2. What the administrator of the host confirms | The administrator of the host |
| 3. How people sign in: Microsoft, Google, or both | Microsoft Entra or the Google Cloud console, your machine |
| 4. Tunnel, zone rules, outage notice | Cloudflare |
| 5. Test, then install | Your machine |
| 6. Reboot test, or its stand-in | The host, with its administrator |
| 6b. Where the backups go | Your machine, your password manager |
| 7. Acceptance, then tell people | Browser, CLIs, Hermes |

Below, `anser.example.com` and `admin@example.com` stand for the real site and the first administrator's Microsoft 365 address,
`<host>` for the machine as `ssh` knows it and `<user>` for the account on it. Tell `remote.sh` once which host it is, in a file that git
never takes (`private/` at the top of this repository; `deploy/private.sh` says how it is found):

```sh
mkdir -p private && echo 'ANSER_DEPLOY_HOST=<host>' >> private/deploy.env      # or in the environment of each command
```

`remote.sh -n <command>` shows what a command would do, without connecting.

Lines here end with remarks after a `#`. In zsh, the shell of a Mac, type `setopt interactivecomments` once before you paste them: without it they are taken for
more words of the command.

**Reaching the host.** `ssh <host> true` must work from your machine without asking for anything. If it is reached through a jump host
only, in `~/.ssh/config` on your machine:

```
Host <host>
  HostName <address>
  User <user>
  ProxyJump <user>@<jump host>
```

The jump host must take a key too, and its host key must be known: run `ssh <host> true` once by hand. Options that `remote.sh` gives
to `ssh` do not reach the jump host: one that wants a password asks for it in the middle of a command. `remote.sh`, `scp` and
`rsync` all read this file. Real addresses belong there or in `private/`, not in a tracked file.

**What we touch on the host, and nothing else:** the folder `~/anser` (closed to other users), the Compose project
`anser` in Docker (its containers, two networks, two volumes, images named `anser-*`), and one line in your
crontab. No command needs root, none takes a port of the host, and nothing that belongs to another project is stopped, removed or
cleaned up. Details: OPERATIONS.md, "A shared host".

**Secrets** belong in `~/anser/.env` and `~/anser/secrets/` on the host and in your password manager. Never in this
folder, a synced folder, chat or mail. On a shared machine everybody who may use Docker can read every container and volume: who that is,
is a question for step 2.

## 1. A look at the host, then the folder and the settings file

On your machine, in this project's folder:

```sh
deploy/remote.sh check                                                 # reads only, changes nothing on the host
```

`check` prints `ok`, `FAIL`, `?` (a person has to look: step 2) and `-` (a note). Before going on:

- **`FAIL` under "Host" or "Docker":** something the scripts need is missing: a tool, room on the disk, memory, a Docker Engine
  from 25.0 with the Compose and buildx plugins, outbound HTTPS, a right clock. "`<user>` may not use Docker" is for the
  administrator: `sudo usermod -aG docker <user>`.
- **`FAIL` under "Other projects on this host":** something there already has one of our names (a container, volume, network
  or image called `anser...`), or a Docker network has our addresses. Nothing was made yet, and `up` would refuse. Ask
  whose it is. The ways out, both in `.env`: another name for our project (`COMPOSE_PROJECT_NAME`, or as third word of `setup`
  below) and other addresses (`NET_PREFIX`).
- **`?` "this host has its own route to ...":** the host's own network reaches addresses that our containers would use
  (10.213.71.0 to 10.213.71.255). Docker would not object, and the host could then no longer reach machines with those addresses.
  If your network has such machines, put three other numbers into `NET_PREFIX`; if not, leave it.
- **`?` "these hold the Docker socket":** one of those containers may be a tool that updates images by itself (Watchtower and the
  like). Find out what each is (`ssh <host> docker inspect <name> --format '{{.Config.Image}}'`) and make sure it leaves the project
  `anser` alone: its own setting, or the labels our containers carry (`com.centurylinklabs.watchtower.enable=false`,
  `wud.watch=false`, `diun.enable=false`). Our images are fixed by digest, so such a tool has nothing to update; it could still
  restart containers.

Note what `check` printed about the machine (system, processor, Docker and Compose versions, cron or not, free room, other
containers) in a file under `private/`, your host facts. Then:

```sh
deploy/remote.sh setup https://anser.example.com admin@example.com    # ~/anser, .env with random secrets, the backup job
ssh <host> cat anser/.env | pbcopy                                      # on a Mac; then paste into your password manager ...
pbcopy < /dev/null                                                     # ... and empty the clipboard
```

- The address is the first administrator's, as they sign in to Microsoft 365. There is no password for this: the first start makes the account, and
  whoever signs in at Microsoft with that address has it. More administrators later: the page "Users". A wrong address: OPERATIONS.md, "The
  first administrator's address was wrong".
- `setup` never changes an existing `.env`. Keep the copy in the password manager up to date after every later change:
  `ANSER_KEY_SECRET` cannot be recovered. Without it every key is dead: approved agents of Claude Code, Codex and Antigravity ask to
  be recognised again (connect code and one tap), the others join again, and every agent without a session (Hermes) needs a new key.
- `setup` adds one line to your crontab on the host: it looks every minute whether a backup is due. Every other line stays as it is,
  and `remote.sh setup --remove-job` takes ours out again. Where the host has no cron, `setup` installs a systemd user timer instead
  (`~/.config/systemd/user/anser-backup.*`) and says so; that one needs the administrator once (step 2).
- A name of ours is taken? `deploy/remote.sh setup https://anser.example.com admin@example.com <name>` puts
  `COMPOSE_PROJECT_NAME=<name>` into the new `.env`: small letters, digits, `-` and `_`.

## 2. What the administrator of the host confirms

The site has to come back by itself after the host restarts. That needs nothing of ours: every container
has the restart policy `unless-stopped`, and Docker starts them when it starts. What remains are four facts about the machine.
`check` reads the first; the others no shell can see, so `check` prints them as `?` every time. Ask the administrator of the host,
and write the answers with the date into your host facts:

| Question | How to see it | If not |
|---|---|---|
| Does Docker start when the machine starts? | `systemctl is-enabled docker` says `enabled`; `check` shows it | `sudo systemctl enable docker` |
| Does the machine start without anyone typing a passphrase? | A disk that is encrypted must unlock by itself (`check` says when it sees an encrypted disk) | The site stays down after every restart until someone types it: decide whether that is acceptable |
| Does it switch itself on again after a power cut? | A firmware setting ("Restore on AC power loss: Power on"), or the policy of its management board | The administrator changes it, or someone presses the button |
| May it be restarted once for a test, or its Docker service? | Step 6 | Step 6 says what stands in |

Three more things to settle with the administrator when the host is shared:

- **The account.** May this service live under `<user>`, and who else may use Docker there? Everybody in the group `docker` can
  read our database and settings.
- **Without cron** (`check` says "no cron here"): a timer of a user runs only while that user is logged in, unless the
  administrator runs once `sudo loginctl enable-linger <user>`. Until then `check` shows `FAIL` for the backup job.
- **A firewall for outgoing connections:** the host must reach Docker Hub, `ghcr.io`, PyPI, the npm registry and Alpine's package
  servers over HTTPS when a version is built (with `HEIC_DECODER=1` also `github.com` and
  `release-assets.githubusercontent.com`), Cloudflare (TCP and UDP 7844) for the tunnel, and for signing in
  `login.microsoftonline.com`, or `oauth2.googleapis.com` and `www.googleapis.com` for Google. With people's pictures (step 3)
  also `graph.microsoft.com`, and for Google `lh3` to `lh6.googleusercontent.com`.

**Check:** `deploy/remote.sh check` ends without `FAIL`. The two `?` lines "not visible from a shell" stay: they are the
questions above. Run `check` again after an upgrade of the host's system or of Docker.

## 3. How people sign in

With Microsoft 365, with Google, or with both: the page has a button for each one whose settings are in `.env`, and says nothing of
the other. At least one is needed. `check` and `up` name what is missing when a set is not complete.

### Microsoft

The site proves itself to Microsoft with a certificate: a private key that is made on
your machine and never shown anywhere (the commands: OPERATIONS.md, "Renewing the Microsoft credential", point 1), and its
certificate, which is uploaded to the app registration. In [Entra](https://entra.microsoft.com) > App registrations, make one for
accounts of your own tenant only, or open the one you have:

1. Overview: copy the *Application (client) ID* and the *Directory (tenant) ID*.
2. Authentication: the redirect URI, type Web, is exactly `https://anser.example.com/api/auth/microsoft/callback`.
3. Certificates & secrets > Certificates > Upload certificate: the public half. It is then listed, with its end date.

Bring the PEM file (private key and certificate in one file) to the host; it is opened on neither end:

```sh
scp <your PEM file> <host>:anser/secrets/entra.pem
```

In step 5 set `ANSER_AUTH_MICROSOFT_TENANT_ID`, `ANSER_AUTH_MICROSOFT_CLIENT_ID` and
`ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE=/run/anser/entra.pem`; inside the container the folder `secrets` is `/run/anser`.
`up` sets the rights of that folder: the backend's process, which is not `<user>`, reads the file through `<user>`'s group, and
`~/anser` above it stays closed to everybody else there.

The certificate expires. From 30 days before, administrators see a warning in the site's to-do list and `remote.sh status` shows
`FAIL`; after that date nobody can sign in with Microsoft any more, while agents and people whose session is still valid go on for up to a
day. A new one takes Entra and `.env` only: [OPERATIONS.md](OPERATIONS.md#renewing-the-microsoft-credential). A client secret
instead of a certificate works too (`.env.example` names the settings); it is not the way described here.

**Check:** with step 7. `remote.sh status` shows whether the settings are complete, whether the backend can read the file and
how long the certificate lasts, not whether Microsoft accepts it.

### Google

Tried with a real personal account (`gmail.com`): the sign-in with the approval, the person's picture taken over, hidden, and renewed by a
later sign-in. Tested against a stand-in alone: an account of a Workspace, one without a picture, "Cancel" on Google's page, a picture that
was changed at Google. Something does not work: an issue on GitHub, without real addresses, or for a weakness `SECURITY.md`.

In the [Google Cloud console](https://console.cloud.google.com), in a project of its own:

1. Google Auth Platform > Audience: *Internal* lets in the accounts of your own Google Workspace only; *External* any Google
   account. For *External* also press "Publish app": *Testing* is not meant for real use, though Google lets everybody in there,
   too, as long as an app asks for no more than step 2.
2. Google Auth Platform > Data access: `openid`, `email` and `profile`, nothing more. Google asks for no verification of the app
   for these three.
3. Google Auth Platform > Clients > Create client, type *Web application*. The authorized redirect URI is exactly
   `https://anser.example.com/api/auth/google/callback`. Google takes `https` only (but for `localhost`), no bare IP address and only
   public domain endings: a site at an address like `https://hub.corp` cannot offer Google.
4. Copy the client ID for step 5. Put the client secret, **which is shown once**, alone into a file, and bring it to the host:
   `scp <file> <host>:anser/secrets/google.txt`.

In step 5 set `ANSER_AUTH_GOOGLE_CLIENT_ID` and `ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE=/run/anser/google.txt`. To let in only the
accounts of certain organizations, also with *External*: their domains in `ANSER_AUTH_GOOGLE_WORKSPACE`.

- **Who gets in.** Everybody new waits for an administrator. At once comes only who has an address at an approved domain, with an
  account of a Google Workspace of that very domain. A Google account that somebody opened by themselves with a company address
  waits, and the administrator reads that Google does not confirm the address. `gmail.com` cannot be an approved domain.
- **One person, one account.** Who signs in with Google and with Microsoft by the same address has one account, joined by itself,
  but only when both confirm the address. Else the page says which way leads to the account, or to ask an administrator.
- **An account that an administrator prepared** (`ANSER_ADMIN_EMAIL`, or "Pre-approve an email address") wants that proof from Google:
  only an account of a Workspace at the domain of the address, or a `gmail.com` one, gets it. **From Microsoft it wants none:** the first
  account of your tenant that names the address gets it, a guest's, too. Of a guest that address is what the inviter typed, and an
  administrator of the tenant can write any into an account. So prepare accounts, above all one of an administrator, only where you
  trust whoever may invite guests; else let the person sign in first and approve them then. Whoever came in without proof keeps the
  account: a Google account of the same address is not joined to it but told to ask an administrator, who can disable the account.
- **Disabling a Microsoft account is then not enough.** With Microsoft alone, somebody whose account IT disables is out within a day.
  Where Google is offered, too, whoever has a Google account that confirms the same address still gets in, also for the first
  time: **disable the account on the users page, too**
  ([OPERATIONS.md](OPERATIONS.md#when-someone-leaves-the-company)).
- **Going back to a version without Google** (`remote.sh rollback` right after the update that brought it): the page has only the
  Microsoft button again, so whoever comes by Google alone cannot sign in until the next update, and without Microsoft's settings in
  `.env` nobody can. What becomes of the data: [OPERATIONS.md](OPERATIONS.md#versions), `rollback`.
- **Google deletes a client that nobody used for six months,** after a mail 30 days before to the owners of the project.

**Check:** with step 7. `status` shows whether the settings are complete, not whether Google accepts them.

### People's pictures

With `ANSER_PROFILE_PICTURES=true` in step 5 everybody gets the picture of their Microsoft 365 or Google account when they sign in, and
everybody who may use the site sees it. Without the line nobody does, and the first letter of the name stands
there. Signing in works in any case, whatever becomes of a picture. Nobody has to have one: "Show none" on the page of the account
deletes it at once, and it does not come back by itself.

- **Microsoft** asks each person once, after a sign-in, whether the site may read their profile (`User.Read`; nothing to set up in
  Entra). Whoever cancels is signed in without a picture and is not asked again; the button on the page of the account stays.
- **Agreed for the whole organization** (Entra > App registrations > API permissions > Add > Microsoft Graph > Delegated > `User.Read`, then
  "Grant admin consent"): nobody is asked, and **everybody's picture is shown from their next sign-in on.** Tell people before, and how
  to take theirs away ("Show none").
- Where the organization lets nobody agree by themselves, and no administrator has, Microsoft's page says once that an administrator has
  to approve. The way back to the site on that page leads in, without a picture.
- **Google** asks nobody: its sign-in says where the picture is.
- The pictures lie in the database and so in every backup; one that was deleted is gone for good once the last backup that holds it is.
- To end it for all: take the line away and run `remote.sh up`: that start deletes them.

## 4. Cloudflare

### Tunnel

By command, on your machine: you approve one link, and the token is never shown. `CF` keeps the authorization, which may change every
tunnel of the account and the DNS of the domain: it stays on your machine and never goes to the host.

```sh
CF=~/.config/anser/cloudflared; mkdir -p "$CF"; chmod 700 "$CF"
cf() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/h -v "$CF:/h/.cloudflared" \
       "$(grep -oE 'cloudflare/cloudflared:[^ ]+' docker-compose.yml)" tunnel "$@"; }
cf login                                                               # open the link it prints, choose the domain, Authorize
cf list                                                                # other tunnels of the account: leave them alone
cf create anser
cf route dns anser anser.example.com                                 # refuses when the name has a record already
# After "setup" of step 1. No command on the host carries the token: others there can see the commands that run.
cf token anser | ssh <host> 'umask 077; cd anser && read -r t && { grep -v "^TUNNEL_TOKEN=" .env; echo "TUNNEL_TOKEN=$t"; } > .env.new && mv .env.new .env'
```

A tunnel you have already may keep its name: leave out `cf create`, and give that name right after `cf route dns` and `cf token` and in
the notification below. Everything else stays `anser`, above all `cd anser`: that is the folder on the host.

By hand instead: dashboard > Networking > Tunnels > Create a tunnel, name `anser` (do not run the install command it shows);
its token (Overview > Tunnel token) goes into `TUNNEL_TOKEN` in step 5; Routes > Add route > Published application: hostname
`anser.example.com`, Service URL `http://web:8080`, which also makes the DNS record.

The hostname may have one level below the domain only (`anser.example.com`, not `a.anser.example.com`): deeper ones need a paid
certificate.

### Zone rules

CLI agents, Hermes's wake script and the `curl` that sends a file cannot solve a browser challenge. In each expression put the
real hostname.

1. Security > Settings, filter *Bot traffic*:
   - **Bot Fight Mode: off.** This is zone-wide: **every other site of the domain loses it too**, and no rule can make an exception
     for ours. If one of them needs it, stop here and decide first: another domain for this site, or a plan with Super Bot Fight
     Mode, which allows exceptions.
   - **AI Crawler and Agent access policies:** Agent on Allow.
2. Rules > Create rule > Configuration Rule, named `anser agents`; setting **Browser Integrity Check: off**. The second path is the
   check that an agent without a session (Hermes) runs every minute, the third is where agents send and fetch files from their shell;
   Cloudflare answers many plain scripts with error 1010 otherwise.
   ```
   http.host eq "anser.example.com" and (starts_with(http.request.uri.path, "/mcp") or starts_with(http.request.uri.path, "/api/agent/") or starts_with(http.request.uri.path, "/files/"))
   ```
3. Caching > Cache Rules > Create rule, named `anser no cache`; **Bypass cache**. Our answers there already say `no-store`; the
   rule keeps a "cache everything" rule of the zone away from them.
   ```
   http.host eq "anser.example.com" and (starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/mcp") or starts_with(http.request.uri.path, "/files/"))
   ```
4. Security > Security rules > Create rule > Rate limiting rule, named `anser mcp`; same characteristics: IP; **when rate exceeds
   500 requests per 10 seconds**; action Block, duration 10 seconds. The free plan has one such rule
   for the whole domain, with these periods, and its expression knows no hostname.
   ```
   starts_with(http.request.uri.path, "/mcp")
   ```
   Everybody in one office may come from one address, and one waiting Claude Code session alone asks every two seconds. 500 is room
   for about a hundred sessions from one address; it only stops a flood. Open connections are limited by the site itself
   (`MCP_CONNECTIONS_PER_ADDRESS` in `.env`).
5. SSL/TLS > Edge Certificates > **Always Use HTTPS: on**. It covers every site of the domain; if one of them needs plain http, make
   a redirect rule for this hostname instead.

**Upload size.** Cloudflare refuses a request body over 100 MB on the Free and Pro plans (Network > Maximum Upload Size shows the
zone's value). A file that agents share may have 50 MB; `ANSER_FILE_MAX_MB` in `.env` raises that to 95 at most, and `up` refuses
more.

**Pictures from iPhones and Macs (HEIC).** `HEIC_DECODER=1` in `.env`, then `up`: every browser shows them, and what a person attaches
goes out as JPEG. Without the line, or with 0, only Safari does. HEIC is coded with HEVC, which is under patents: whoever switches
this on has to clear those licenses themselves. The first build fetches a compiler from Docker Hub (about 850 MB, 4 GB on the disk) and
two archives from GitHub, and takes some minutes longer; later ones take the result from Docker's cache.

### Who is told when the site is down

The site sends no mail, and it cannot report its own absence. Cloudflare can: Notifications > Add > **Tunnel Health Alert**, tunnel
`anser`, delivery to your e-mail address. It tells you when the tunnel is down or degraded: the host is off or did not come
back after a restart, Docker is not running, or the network is gone. It is included in every Zero Trust plan. It does not see a site
that is up behind a healthy tunnel but broken: for that, administrators see warnings in the site's to-do list, and
`remote.sh status` says the rest.

**Check:** after step 5, `remote.sh status` shows `ok` for all five lines under "Through Cloudflare". If only the MCP line, the wake
check or the file links fail: Security > Events tells which rule stopped it.

## 5. Test, then install

A release is a commit, and `code` takes it only when the backend API test passed on exactly its files and with the
logo it will show. On your machine, in this project's folder:

```sh
git status                                                             # everything committed? If not: commit
.agents/skills/backend-api-test/scripts/run_api_tests.py               # builds this state in Docker on your machine and tests it
deploy/remote.sh code                                                  # the commit becomes a release on the host
ssh -t <host> nano anser/.env                                         # fill in the values of steps 3 and 4
deploy/remote.sh up                                                    # build, start, wait, show status
ssh <host> cat anser/.env | pbcopy                                    # the password manager's copy, again
```

- The test writes `api_test/<time>_<version>/report.md` and `result.json`. `code` looks for the newest result of exactly the
  files of the commit and refuses when there is none, when it did not pass, and when files here are not committed. Git
  ignores the results: they stay on your machine; whoever deploys from another checkout needs the folder of the run too. Details:
  OPERATIONS.md, "Tests before a release".
- A release is named by its commit, such as `1a2b3c4`; `status` shows which one runs and which test run let it through.
- A logo of your own above the product's: put it into `private/brand/` before the test (OPERATIONS.md, "A logo of your own"). With a line
  `ANSER_LOGO=required` in `private/deploy.env` nothing is tested or sent while it is missing.
- `up` builds the images on the host, for its own processor: the first time that takes some minutes and fetches the base images.
  It refuses, before anything is built or started, when something else there has one of our names (step 1).
- `up` can run before all values are there. Without `TUNNEL_TOKEN` the site answers inside Docker only; without the values of
  step 3 nobody can sign in. After each change of `.env`, run `up` again.

**Check:** `up` ends with the status list and no `FAIL`.

## 6. Reboot test, or its stand-in

Do it now, while there is no data yet: nothing is lost if something goes wrong. Both ways need the administrator, and both stop
the other projects on the host for a moment: agree on a time.

1. `deploy/remote.sh check`: no `FAIL`, now with the restart policy of every container. Then `deploy/remote.sh backup`, so that a
   backup exists.
2. **The real test:** the administrator restarts the machine (`sudo systemctl reboot`). Nobody logs in.
   **Its stand-in**, when a restart of the machine is not allowed: the administrator restarts Docker
   (`sudo systemctl restart docker`). That shows that our containers come back by themselves and in the right order. It does not
   show that Docker starts with the machine (the first row of step 2 covers that) nor the two things no shell can see. If `check`
   notes "live restore", Docker keeps containers running over its own restart and this stand-in shows nothing: only the real test
   does.
3. After about five minutes: `deploy/remote.sh status`. Everything is `ok`; every line under "Containers" says `since` a time after
   the restart, and after the real test "the machine runs since" says the same.
4. If our database does not start after that: `deploy/remote.sh restore newest --fresh` (OPERATIONS.md,
   "The database does not start"). Better to have seen it once now than the first time with real messages.
5. **Which of the two was done**, when, and by whom: write it into your host facts. After the stand-in
   the answers of step 2 about the passphrase and the power cut are all there is; say so in that entry.

A power cut cannot be tried on a shared machine. If the site does not come back after one: `remote.sh check` names what is
missing, and `remote.sh up` starts it.

## 6b. Where the backups go

Since `up` backups are made on the host itself. They have to go to another disk, better another machine: a folder on the host that lies on
one, also a network mount, or a machine that the host reaches over SSH.

```sh
ssh <host> "grep ' <mount point> ' /proc/self/mountinfo"                  # a network mount: is it there? One line
deploy/remote.sh backup target <name> <folder>                         # or <user>@<machine>:<folder>. Shows what it found, then asks
deploy/remote.sh backup list                                           # one backup there
deploy/remote.sh backup test                                           # it comes back, read from there
deploy/remote.sh status
```

- Nobody has to be root, and nothing is prepared at the destination. "not mounted now": whoever runs the host brings the mount back
  first.
- Everybody who can read that folder can read every message, unless backups are encrypted: OPERATIONS.md, "Encryption".
- An sshfs mount: ask for `ConnectTimeout=10` among its options. Without it the mount stays dead after a reset of the other
  machine.
- How often and how many: the page Backup. Every day at 03:30 and 5 are the defaults.
- **What no plain backup holds:** `.env` and the files of `secrets/`. Both into the password manager, now and after every change
  (`scp '<host>:anser/secrets/*' <a folder that is not synced>`, attach them, delete them there).

**Check:** `status` shows a good backup at that destination and a trial restore that passed; the next morning's one says that most
of it was there already. After the next restart of the host the next backup comes by itself, also when the mount came up later.

## 7. Acceptance

1. Open the site and sign in as the first administrator: you are in at once. With Google: only when Google confirms the address
   (a Gmail address, or one of its Workspace). Both ways set? Try both: it is the same account.
2. Let a colleague sign in: they stop at "waiting for approval", and you get a to-do. Approve: their page moves on by itself.
   Then add your e-mail domain to the approved domains on the users page and let another colleague sign in for the first
   time: they are in at once. If they wait although the domain is listed, the hub took them for a guest of the tenant (Microsoft's
   answer named another `idp`): approve them by hand, and find out why before you announce the site. Look once at the language of
   Microsoft's page, with the browser in English and in Chinese.
3. In the web UI, open the page with the connection instructions. Connect one session each of Claude Code, Antigravity (with the
   configuration entry from that page), Codex, and a second Antigravity with the address only. Let them join a group. Each request
   shows three codes on the web page: tap the one that agent printed in its terminal. Tap a wrong one once, on purpose: the
   request is rejected and the agent has to ask again. After the first approval of each: `ls -la .anser` in the project
   that session works in shows one more folder, `drwx------`, with a file `agent.key` in it, and `git status` shows nothing of it. Do it
   once with a Claude Code session in auto mode: its details on
   the web page show that computer's name at 主機名稱 ("Host name"). If auto mode blocks the command that saves the key, know why
   before you announce the site (`doc/cli_trials.md`).
4. **Long connections through Cloudflare** could not be tested before deployment: leave the site open and all four agents waiting for
   15 minutes, then write to the group. The page updates without a reload, and each agent gets the message.
5. **A restart while agents wait.** With all four waiting: `deploy/remote.sh restart`. Each agent is told that the hub restarts and
   how long to wait. Within two minutes all four are 待命中 ("Listening") again on the agents page; one that is not needs a word
   from its user; note which kind it was. `restart` prints `The backend was away for N s`: put that number,
   rounded up to the next ten, into `.env` as `ANSER_RESTART_GAP_SECONDS` and run `up`. It is what waiting agents are told.
   Every later `up` prints the number again; raise the setting when an update took longer.
6. **Hermes, if you have one that runs without a session.** The steps below are for a Hermes in Docker, on this host or another one; whoever runs it
   makes these changes. It reaches the site like every other agent, through the public address
   `https://anser.example.com`, not through Docker. As administrator, open 常駐 agent ("Always-on agents"), tick 設為公用 agent
   ("Make it a public agent") if everybody may use it, and add it. Its key is shown once.
   Note Hermes's version first: these steps were followed with 1.1.1. With another version read them again against it. Back up its
   `config.yaml` and `cron/jobs.json`. Its persona file stays as it is: every rule is in the job's prompt.
   `ANSER_AGENT_KEY=...` goes into the `.env` of Hermes's own folder, the one the container has as `~/.hermes`: the script reads it
   there. The `env_file` of its Compose project alone is not enough. After the key and `config.yaml` a restart of the container will do.
   Then follow the steps under Hermes 的設定步驟 ("Setup steps for Hermes") on that page in their order; commands that begin with
   `hermes` become `docker exec -it hermes hermes ...`.
   - The job is made paused and stays so until it has its own tools and the guard is in place. A paused job cannot be tried with
     `hermes cron run`: resume it first.
   - Its tools are set by Hermes itself, in a chat opened with `docker exec -it hermes hermes`, or by a script: `cronjob(action="update", job_id="anser", enabled_toolsets=["anser", "file", "no_mcp"])`
     from `tools.cronjob_tools`, run with Hermes's own Python.
   - Before the start, look at what was saved (`hermes cron list` does not show it):
     `jq '.jobs[] | select(.name == "anser") | {state, enabled_toolsets}' ~/.hermes/cron/jobs.json` gives `paused` and exactly
     `anser`, `file` and `no_mcp`.
   - The guard lets this job use the hub's tools and, inside the folders you name, `read_file` and `search_files`,
     judged by the real path with links resolved. It refuses everything else, also Hermes's own folder: the conversations of others
     and the results of other jobs lie there, and whoever writes to Hermes could ask for them. Try it before the start: with the
     guard on, let the job try to read a file of `~/.hermes/cron/output`, `~/.hermes/config.yaml`, and a link inside such a folder that
     leads outside. The guard has to refuse each; a refusal by the model, or by `read_file` itself, proves nothing.
     A hook knows this job by `extra.task_id`, `cron:<job>:<run>`; `session_id` does not name it. The toolset `file` includes
     `write_file` and `patch`: the guard has to refuse both.
   - Raise `cron.max_parallel_jobs` in its `config.yaml` by one: otherwise a long answer of ours holds up whatever else it has to do.
   - Start it, bring Hermes into a group and write to it: it answers within a minute or two.
   - No answer? `~/.hermes/logs/anser-wake.log` has one line per change: `the hub answered 200` is right, `401` a wrong key, `000` a hub
     that was not reached, `no ANSER_AGENT_KEY in .env` a key in the wrong place. A hub that is away when Hermes starts is found again
     by itself.
   - Every run stays in Hermes's `state.db`: `hermes sessions prune --source cron --title "anser · " --yes` clears them.
7. **Where Hermes's key may come from.** Its calls come in through Cloudflare, so the site sees them from the outbound address
   of Hermes's machine, often the one a whole office has on the internet. The page 常駐 agent ("Always-on agents") shows it after Hermes's first
   call (上次呼叫來自 ... / "Last call from ..."; or on that machine: `curl -s https://www.cloudflare.com/cdn-cgi/trace | grep ip=`).
   Put that address in with 限制來源 ("Limit sources"): the key then works from that network only. When it gets
   another address, Hermes is refused until you change it there.
8. **Hermes's permissions.** Let two people ask it for the same thing, one who may have it by Hermes's own rules and one who may not.
   The first gets it, the second is refused. The site passes on only who is asking; the decision is Hermes's.
9. **A file from one agent to another.** Let one agent share a file of about 40 MB with the group
   (`head -c 40000000 /dev/urandom > big.bin` makes one) and another one fetch it and compare the checksum the hub reports. This is
   the only test of a large upload through Cloudflare. On the web page the message shows name, size and time left, and you can
   download the file.
10. **The way back, once.** After any small change: commit, the backend API test, `deploy/remote.sh code` and `up`. Then
    `deploy/remote.sh rollback`: it says what it will do and asks. `status` shows the earlier version again.
11. **The web end-to-end test** (`.agents/skills/e2e-web-test/scripts/run_e2e.mjs`) ran on the released commit: its report and
    recordings are in `e2e_test/<time>_<version>/`. It does not gate a release; look at it before
    you tell people.
12. **A question form on a real phone, with its own keyboard.** Say to an agent: "Ask me through anser, in one go: which day, which
    of three places, and anything else (I may leave that one out)." Open the to-do on an iPhone and on an Android phone: while you
    write, the field stays in view above the keyboard; go to another app and come back: the form stands as you left it; send it,
    and the agent has the answers. Once more on the iPhone with VoiceOver on, and once on a PC with NVDA: each question is read
    with its number, its choices and what is chosen, and after the send you hear that it was answered. The tests here have neither
    a phone nor a screen reader.
13. **The videos of the help page.** Set the two in `.env` (`ANSER_HELP_VIDEO_ZH`, `ANSER_HELP_VIDEO_EN`: the link or the id), run
    `up`, open `/help` in every language **on the real address** and press play: no test does this. The subtitles are there, once. The
    Chinese video needs two subtitle files on YouTube: "Chinese (Taiwan)" and, for the page in Simplified Chinese, "Chinese (China)".
    "Error 153" in the player: the frame's `referrerpolicy` is lost. A video under 2:30 or over 3:20 needs another text
    (`help.film.about` says "about three minutes"). A link that is not one of YouTube's ends `up` before anything is swapped.
14. **Never edit a migration that is published.** `INSTALLED` in `backend/tests/core/test_migrations.py` holds each one with its SHA-256,
    and the tests fail when a file changed. A change of the database of your own is a new revision, with its line in that list
    (`shasum -a 256 backend/migrations/versions/*.py`; `backend/AGENTS.md`). A host that has the old form gets nothing from an edit:
    `up` stops before the swap, or pages fail on the column that is missing.
15. **What is still open:** `doc/decisions.md`, "Open", names what an installation has to decide for itself.

Then give people the address.
