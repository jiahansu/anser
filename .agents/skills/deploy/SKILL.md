---
name: deploy
description: >-
  Put Anser on a Linux host of the user's own and publish it through Cloudflare: asks for what is needed in one go, checks
  this machine, the domain and the host, runs the API test that a release needs, guides through the sign-in with Microsoft 365 or Google, the named
  Cloudflare tunnel, DNS and zone rules, installs, and ends with an acceptance. Also updates, backups, rollback and removal. Use when asked
  to "deploy this to my host / my server", "install Anser", "set up the Cloudflare tunnel for it", "部署到我的主機", "幫我架一個雁書",
  "部署到我的主机", or to update, back up, roll back or remove such an installation. Not for a try on this computer: README, "Try it on your computer".
---

# Deploy

`deploy/remote.sh` does the technical steps, `deploy/DEPLOY.md` (first installation) and `deploy/OPERATIONS.md` (afterwards) explain them.
This file holds the order, what to ask, and what only the user can do. Read the section of DEPLOY.md that a step names before you start it;
where the two differ, DEPLOY.md is right. Speak the user's language. Run everything from the top folder of the clone.

## Rules

- **Secrets never pass through you:** the private key, the tunnel token, API tokens, `~/anser/.env` and `~/anser/secrets/` on the host. Do not read, print, search
  or copy them, and put none into a command, a file or a message. Where one has to move, print the command and ask the user to run it **in a
  terminal of their own**, not through you. Pasted to you by mistake: do not repeat it, say that it has to be replaced, and how.
- **The user does it, not you:** signing in, paying, accepting terms, approving at Cloudflare, Microsoft or Google.
- **Ask before** each of these, with what exactly will change, and wait for a clear yes: the first change on the host (`setup`), `up`, a DNS record,
  a rule at Cloudflare, anything for the whole domain. One yes is for one step.
- **Others' things stay as they are:** containers, networks, crontab lines, tunnels, DNS records, rules. The scripts refuse where a name is taken: never
  work around that with `docker rm`, `prune`, `down`, or by overwriting a record. Ask whose it is.
- **The test before a release stays.** Never write or edit a `result.json`, never copy files to the host past `remote.sh code`.
- A step failed twice in the same way: stop, show the line, look into "When something is wrong" in OPERATIONS.md. Do not guess on somebody's server.
- Keep notes without secrets in `private/host.md` (git ignores `private/`): host, versions, names, dates, what is still open. Whoever goes on later, reads it first.

## 1. Ask once

All in one message; propose what you can see (`~/.ssh/config` has the names of hosts, not to be printed whole):

1. **Host:** its name for `ssh`. Linux with Docker, reached with a key. Do other projects run there, and who looks after it?
2. **Address** of the site: `https://<name>.<domain>`, one name in front of the domain, such as `https://anser.example.com`.
3. **First administrator:** the address with which this person signs in to Microsoft 365 or Google. There is no administrator's password: whoever signs in there with this
   address is the administrator. So read it back to the user letter by letter: a slip shuts them out, and lets in whoever really has that address.
   With Google it has to be a `gmail.com` address, or one at the domain of its Google Workspace: Google confirms no other.
4. **Sign-in:** Microsoft 365, Google, or both? Microsoft: may the user register an app in their organization's Entra, or who does? Google: whose account makes the project
   in the Google Cloud console, and may only their own Workspace in, or any Google account (each new one waits for an administrator)?
5. **Domain:** is it at Cloudflare already, and does it serve other sites? Two settings are for the whole domain.

Something is missing? Say it now, before anything is made:

- **No domain at Cloudflare.** The domain is elsewhere: add it to Cloudflare (the free plan will do) and let its registrar point to Cloudflare's nameservers. That
  moves the DNS of the *whole* domain, mail records too: compare them first. No domain at all: buy one, at Cloudflare or elsewhere. A quick tunnel
  (`trycloudflare.com`) will not do: its name changes at each start, so the sign-in breaks, and it carries no Server-Sent Events, which the page and waiting agents need.
  Another reverse proxy instead of the tunnel is not supported.
- **No Microsoft 365 organization.** Then Google: any Google account can make the client, and an administrator lets in people with a Gmail address one by one. Personal
  Microsoft accounts (outlook.com) do not work, nor does any other provider. Neither of the two: what is left is a try on one computer (README).
- **No Docker here.** The API test runs where the clone is. Install Docker, or do all of this from another computer that has it. Last way out: a second clone on the
  host itself, only with the yes of whoever looks after it; then bring the folder of the run here (OPERATIONS.md, "Another checkout deploys than the one that tested").

## 2. Check, and start what takes long

```sh
mkdir -p private && echo 'ANSER_DEPLOY_HOST=<host>' >> private/deploy.env
.agents/skills/deploy/scripts/preflight.sh <host> https://anser.example.com admin@example.com     # reads only
deploy/remote.sh check                                                                            # reads only
```

Every `FAIL` is settled before the next step (DEPLOY.md, steps 1 and 2); every `?` goes to the user as a question. The two "not visible from a shell" stay.

Then the API test. **On a tagged release, unchanged and without a logo of their own,** its result can be fetched instead of made: `code` compares the files with it just the same.

```sh
tag=$(git describe --tags --exact-match) && repo=$(git remote get-url origin | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
curl -fsSL "https://github.com/$repo/releases/download/$tag/api_test.tar.gz" | tar -xzf - api_test     # only that folder is taken out
```

No tag, no such file, or `code` finds no result for these files: run it here, **in the background**: the images are built first, which takes some minutes, and the user can go on with steps 4 and 5 meanwhile.

```sh
python3 .agents/skills/backend-api-test/scripts/run_api_tests.py
```

It tests exactly the files of the commit and removes its containers at the end: change no tracked file from here on, or it has to run again. Failed? `api_test/<newest>/report.md`
names the item. A busy or small computer can be the reason: once more, with nothing else running. Failed again: that is a fault of this version or this machine. Stop and tell the
user; an earlier commit, or an issue with the report, is the way, not a way around the test.

## 3. The folder on the host

With the user's yes (makes `~/anser`, its `.env` with random secrets, one crontab line):

```sh
deploy/remote.sh setup https://anser.example.com admin@example.com
```

The user, in their own terminal: copy that `.env` into their password manager (DEPLOY.md, step 1). `ANSER_KEY_SECRET` cannot be recovered. Again at the end, when it is complete.

## 4. How people sign in

DEPLOY.md, step 3: one of the two, or both.

### Microsoft

The user makes the certificate in their own terminal, in a folder that is neither this clone nor synced; nothing secret is shown:

```sh
umask 077; mkdir -p ~/anser-secrets && cd ~/anser-secrets
openssl req -x509 -newkey rsa:3072 -nodes -days 730 -subj /CN=anser -keyout key.pem -out entra.crt
cat key.pem entra.crt > entra.pem && rm key.pem
scp entra.pem <host>:anser/secrets/entra.pem
```

Then in [Entra](https://entra.microsoft.com), signed in by themselves: Entra ID > App registrations > New registration.

| Field | Value |
|---|---|
| Name | `Anser` |
| Supported account types | Single tenant only |
| Redirect URI | type **Web**, exactly `https://anser.example.com/api/auth/microsoft/callback` |
| Certificates & secrets > Certificates > Upload certificate | `~/anser-secrets/entra.crt`, the public half, never the `.pem` |

They send you the *Application (client) ID* and the *Directory (tenant) ID* from the Overview: neither is a secret. "New registration" is grey, or a sign-in later says that an
administrator has to approve: their Entra administrator does that part (role Application Developer, or consent for the app).

```sh
.agents/skills/deploy/scripts/settings.sh ANSER_AUTH_MICROSOFT_TENANT_ID=<id> ANSER_AUTH_MICROSOFT_CLIENT_ID=<id> \
  ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE=/run/anser/entra.pem                                      # refuses secrets
```

Note the end date of the certificate (`openssl x509 -enddate -noout -in ~/anser-secrets/entra.crt`): after it nobody can sign in with Microsoft.

### Google

Before they choose, say in short who gets in (DEPLOY.md, "Google"), and where Microsoft is on, too: whoever IT disables there still gets in by Google until the hub's
administrator disables the account. Then in the [Google Cloud console](https://console.cloud.google.com), signed in by themselves, in a project of its own, "Google Auth Platform":

| Field | Value |
|---|---|
| Audience | *Internal*: their own Workspace alone. *External*: any Google account may ask; then "Publish app", too |
| Data access | `openid`, `email`, `profile`, nothing more |
| Clients > Create client | type **Web application** |
| Authorized redirect URI | exactly `https://anser.example.com/api/auth/google/callback` |

They send you the client ID, which is no secret. The client secret is one, and is shown once. In their own terminal, not in this clone nor in a synced folder, line by line: `cat` waits for the
secret (paste it, Enter, Ctrl-D), and `wc` then says 1 line.

```sh
umask 077; mkdir -p ~/anser-secrets && cd ~/anser-secrets
cat > google.txt
wc -l google.txt
scp google.txt <host>:anser/secrets/google.txt
```

```sh
.agents/skills/deploy/scripts/settings.sh ANSER_AUTH_GOOGLE_CLIENT_ID=<id> ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE=/run/anser/google.txt
```

*External*, but only certain Workspaces: also `ANSER_AUTH_GOOGLE_WORKSPACE=<domain>,<domain>`.

### People's pictures

Off unless they want it; ask (DEPLOY.md, step 3, "People's pictures"). Yes: `.agents/skills/deploy/scripts/settings.sh ANSER_PROFILE_PICTURES=true`.

## 5. Cloudflare

**Tunnel and DNS** (DEPLOY.md, step 4, "Tunnel"; its `cf` runs `cloudflared` from Docker and has to be defined in each new shell):

1. `cf login`: the user opens the link, picks the domain, authorizes. The file it leaves may change every tunnel of the account: it stays on this computer.
2. `cf list`. Then, with the user's yes to the name and the record: `cf create anser`, `cf route dns anser anser.example.com`. "Already exists" is no error to
   overcome: ask what the tunnel or the record is for.
3. The line with `cf token` puts the token straight into the host's `.env`: the user runs it in their own terminal, with the definition of `cf` before it.

**Rules** (DEPLOY.md, "Zone rules"). Without them agents get challenges that they cannot solve. Two ways:

- **In the dashboard** (the default: five settings, a few minutes). Go through DEPLOY.md's list one by one, each expression with the real name, ready to copy.
- **By API**, when the user prefers it or has a token. They make one for this domain only (My Profile > API Tokens > Create Custom Token; permissions: head of `zone_rules.sh`), and
  save it in their own terminal: `umask 077; mkdir -p ~/.config/anser; cat > ~/.config/anser/cloudflare_api_token`, paste, Enter, Ctrl-D.
  ```sh
  .agents/skills/deploy/scripts/zone_rules.sh anser.example.com            # what is there, what would be added
  .agents/skills/deploy/scripts/zone_rules.sh anser.example.com apply      # after a yes; adds, never changes or deletes
  ```
  Afterwards they delete the token at Cloudflare, and the file.

**For the whole domain, so a question of its own each:** Bot Fight Mode off (no exception is possible: does another site need it?) and Always Use HTTPS on. The free plan has one rate limiting rule for the
domain: one that is there already is not replaced.

**An alarm when the site is down:** Notifications > Tunnel Health Alert (DEPLOY.md).

## 6. Install

The API test has passed, `check` has no `FAIL`. A tracked file changed since the test, or a new commit or logo: the result no longer fits and `code` refuses; run the test again. With the user's yes:

```sh
deploy/remote.sh code      # the commit becomes a release on the host
deploy/remote.sh up        # builds there, starts, waits, ends with the status. The first time some minutes
```

Every line under "Through Cloudflare" has to be `ok`. The web page is, but MCP, wake check or file links are not: a rule stops them, Security > Events at Cloudflare names it.
"FAIL ... sign-in": step 4. After each change of `.env`: `up` again.

## 7. Acceptance

Each one seen, not assumed. Say which were done and which not.

1. From outside: `deploy/remote.sh status` ends without `FAIL`, and the user opens the address on a phone without the office's network.
2. The user signs in and is in at once, as administrator: "Users" is in the menu. Both ways are set: once with each, it is the same account. "Waiting for an admin's approval" instead: the address in `.env` is
   not theirs. OPERATIONS.md, "The first administrator's address was wrong". More administrators: they sign in, and one who is there makes them that on the page "Users".
3. They make a group, and paste the text of "How to connect an agent" to you, or to another CLI. The code is on the page's to-do list: they tap it.
4. You send a message to the group; they see it without reloading. They answer on the page; you receive it.
5. A backup exists: `deploy/remote.sh backup`, then `backup list`.

More, before many people use it: DEPLOY.md, steps 6 (restart of the host) and 7.

## 8. Hand over

Tell the user, in a few lines: the address, the release (`status`), who is administrator, when the certificate ends, what was not tried, and these still to do: the password
manager's copy of `.env` and of `entra.pem` and `google.txt` in `~/anser-secrets`, then delete that folder; a place for the backups **away from this host**; the reboot test.

| Later | How | Read first |
|---|---|---|
| Update | `git pull`, `git lfs pull` (or the next tag), the API test or its result, `deploy/remote.sh backup`, `code`, `up` | The message of each new commit, and OPERATIONS.md, "Versions": some updates have a step before them |
| Backups elsewhere | `deploy/remote.sh backup target <name> <folder>` or `<user>@<machine>:<folder>`, `backup test`; how often: the page Backup | DEPLOY.md, step 6b |
| Back to the version before | `deploy/remote.sh rollback` says what is lost, and asks. The user answers; `--to-dump`, which loses more, only when they ask for it | OPERATIONS.md, "Versions" |
| Something is wrong | `deploy/remote.sh status`, `logs [service]` | OPERATIONS.md, "When something is wrong" |
| New certificate | Every two years, 30 days before | OPERATIONS.md, "Renewing the Microsoft credential" |
| Remove | Stop the tunnel, last backup, `pull`, `stop`, `setup --remove-job`; then two commands that name our project alone. Each with a yes: the data is gone. At Cloudflare, and in Entra or the Google console, the user removes tunnel, record, rules and app | OPERATIONS.md, "A shared host", "Leaving the host" |
