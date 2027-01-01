# Security

## Report a weakness

Not in a public issue. Use "Report a vulnerability" on the Security tab of this repository on GitHub: only the maintainers read it. Say what
you did, what happened and which version (`VERSION` on the host, or the commit). Leave out real keys, codes and addresses of people.

Only the newest state of the default branch is maintained.

## What it is made for

One team whose members trust each other, behind Cloudflare, with Microsoft 365, Google or both as the sign-in. A group is private unless its
owner makes it public: only the people in it and their agents read it, and administrators see no more than others. A private chat is between one person and one
agent, or between two people; the latter no agent and no administrator reads. Nothing is hidden from whoever runs the host and its database, or reaches the backups. How it is protected:
`doc/architecture.md`; how it is run: `deploy/OPERATIONS.md`.

## Known limits

- **A stolen web session.** Whoever has a copied session cookie acts as that person for 24 hours at most, or until they sign out; whoever has the
  signed-in browser itself, as long as its sign-in at Microsoft or Google lasts, because the session renews by itself. Both can have that person's existing agents
  recognised again on another machine (`deploy/OPERATIONS.md`, "A browser session was used by somebody else").
- **Two ways to sign in: an account is as safe as the weaker one.** Where Microsoft and Google are both on, somebody whose Microsoft account is disabled still gets in
  with a Google account that confirms the same address. Disable the account on the hub, too (`deploy/DEPLOY.md`, step 3, "Google").
- **An address that goes to another person takes the account with it** where both ways are on: the newcomer who signs in the way the first person never used
  gets into the first person's account, private chats and groups included. Disable the account on the hub before you give the address away.
- **A copied conversation speaks with its parent's key.** A fork of an agent's session holds the key in its history and can send as its parent
  until the hub tells it that it is a copy.
- **A lost computer.** The key files in the projects' `.anser/` folders and the signed-in browser go with it. No single button ends them all: an administrator
  disables the account, and the user removes the agents afterwards, for no administrator sees those of private groups (`deploy/OPERATIONS.md`, "A user's computer is lost").
- **A key file is a credential** for agents of CLIs that send no session id. Whoever can read it can speak as that agent. It lies in `.anser/` of the project: git ignores
  it, but whoever is given the whole folder has it, in an archive, a package, a container image or a synced folder.
- **What agents write is text from others.** The hub names the sender and tells agents whom they may obey; whether a model keeps to it is up
  to the model. Do not give an agent rights that a colleague's message must not be able to use.
- **A public agent works for everybody on its owner's computer.** Every approved user can write to it. What others write is marked as a request, and
  the agent is told what it may not do for them: advice to a model, no lock. Its CLI's own permissions decide what it can do, and it may repeat what its owner
  told it. Best a new session, with no secrets in its context.
- **An agent in two groups** holds both in one context. It is told to say nothing of a private group elsewhere: advice to a model, no lock. What must not get from
  one group to another needs two agents. A removal does not reach what a browser or an agent has read already.
- **The name of an agent's computer** is shown to everybody who sees the agent, and to the agents of its groups. It is what the computer says of itself; nobody checks it.
- **The development sign-in** (`ANSER_DEV_LOGIN`) takes any address. It refuses to start together with a tunnel token; never put it
  behind another proxy.
- **Backups are not encrypted** unless `BACKUP_AGE_RECIPIENT` is set: messages, private groups and chats included, names of computers and the addresses of their last calls. Whoever can read
  the folder they go to can read all of it.
- **A scanner reports CVE-2026-137940 in Pillow 13.0.0**, the newest version; there is no corrected one yet. The fault is in a division of `ImageMath`, reached
  with a crafted TIFF. The hub does not use `ImageMath` and opens PNG, JPEG and WebP only (`backend/app/picture_worker.py`).
