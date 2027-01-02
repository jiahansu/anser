# anser-launcher

Opens your agents again after your computer was off. You press once on the page of your Anser hub; the sessions that were open come back,
each in its own folder, with its own conversation. New agents can be opened from there too. A computer with this program is called a host.

| | Opens again | Opens new ones |
|---|---|---|
| Claude Code | yes | yes |
| Antigravity, on Mac and Linux | yes | yes, once your hub is in its list: `agy mcp add anser https://<your hub>/mcp` |
| Codex | no | no |

It runs on your computer, under your account, without administrator rights. It calls your hub, nobody can call it: no port is open.

## Install

On Mac and Linux: Node.js 24 or newer, and tmux 3.0 or newer. Then the line that your hub shows under 「主機」 (Hosts):

```sh
curl -fsSL https://<your hub>/launcher/install.sh | sh -s -- https://<your hub>
```

On Windows: Windows 10 of 2019 or newer, and Node.js 24 or newer. In PowerShell:

```powershell
& ([scriptblock]::Create((irm https://<your hub>/launcher/install.ps1))) https://<your hub>
```

What has been tried: on Linux all of it, with a Claude Code that somebody had signed in to. On a Mac that as well, but the installation itself on test
machines only. On Windows everything on test machines only, and not yet with a Claude Code that somebody had signed in to. If something does not
work, please tell us: https://github.com/jiahansu/anser/issues

It asks for the connect code of your hub, shows a code that you press there too, and asks what may be done on this host. Ctrl-C at any
question changes nothing. Run it once more to change your answers: a question where you only press the Enter key stays as it is set. At the end it
says that the installation is complete, and what you have not switched on.

### Language

What you read in the terminal is in Traditional Chinese, Simplified Chinese or English, as your system is set. To choose it yourself:

```sh
anser-launcher set language zh-TW    # or zh-CN, en; auto: as the system is
```

At the installation already: `--language zh-TW` behind the address, on Windows `-Language zh-TW`. The log and `--json` are always in English, and
so is what a program reads on Windows instead of a terminal, as long as no language was chosen.

### Where the program comes from

From your hub: the installer, the program, and each later version. **Whoever runs your hub can therefore put any program into it, and it runs
under your account.** The installer compares the program with a sum (SHA-256), but that comes from the same hub: it shows a broken download, not a
hub that somebody has broken into.

To take it from the releases of the project on GitHub instead, now and at each update:

```sh
curl -fsSL https://github.com/jiahansu/anser/releases/latest/download/anser-launcher-install.sh | sh -s -- https://<your hub> --from-github
```

```powershell
& ([scriptblock]::Create((irm https://github.com/jiahansu/anser/releases/latest/download/anser-launcher-install.ps1))) https://<your hub> -FromGitHub
```

If your hub has no launcher to give, or cannot be reached, the installer says so and stops. It never goes to GitHub by itself.

### Updates

Only when you run `anser-launcher update`, which says what it would take and from where, and asks. Nothing looks for updates by itself, and no
hub can ask for one.

One program serves all hubs that this host is let in on. If these have different versions, `update` takes the newest, whichever hub has it,
and never an older one than you have; `update --hub https://<one of them>` asks only that one. The installer of a hub with an older version leaves
the newer one in its place.

## What it does

- Every half minute it looks which sessions are open, and tells the hub about those that are agents of yours: which one, open or not, the
  last two names of its folder (`works/shop`), and in one word what it waits for, as a permission or a sign-in. About other sessions it tells
  nothing, not even that there are any.
- If you have allowed folders for new agents, it tells the hub the names of these and of the folders right inside them, so that you can choose
  one on the page. Only then.
- An agent that you closed before the launcher came is listed too, if its conversation lies on this host. How it is found stands below. Where one
  cannot be opened, the hub hears the reason in one word: its conversation or its folder is gone, its folder cannot be told for certain, or
  nobody can tell whether it is open.
- When you press for it on the page, it opens an agent's own conversation again, in a tmux window of its own, on
  Windows in a terminal that the launcher keeps without a window. To see it: `anser-launcher open <agent>`. Ctrl-b d leaves it, and it goes on.
- When you press for a new agent, it opens one in a folder that you have allowed here (`anser-launcher allow <folder>`; `anser-launcher allow` alone
  shows which these are), or beside an agent of
  yours that is open, or was when the host went off. Beside one that you have closed: only in a folder that is allowed. It gets the model
  and effort that you chose from what the CLI itself offers. The agent joins your group with an invitation that works once. It lies in a file
  that only you can read, and is deleted when the agent has it, at the latest half an hour later.
- It closes what it opened when you press for that, and nothing that you opened yourself. What you closed by a press is not brought back after
  a reboot, unless you press for it.
- `/clear` closes an agent, and so do `/branch` and `/resume` with another conversation: what goes on in that window is a new conversation of yours,
  which the launcher leaves alone. To open the agent again brings its own conversation back, in a terminal of its own. Or go back
  to it in that window, with `/resume`.
- An agent that it opens gets what your login shell exports, as in a terminal of yours. That is written down nowhere. If the shell does not
  answer, `anser-launcher doctor` says so.
- If a proxy or a certificate of your company is set where you run the setup (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS` and the like), it is kept in
  the settings of the launcher, for it needs them to reach your hub. Only you can read that file.

## What it never does

- It reads no conversation. It sees the names of their files, which are their ids, and when one was written to last:
  `~/.claude/projects/*/*.jsonl` and `~/.gemini/antigravity-cli/conversations/*.db`. Which folder one belongs to, it takes from two lists: the
  paths under `projects` in `~/.claude.json`, and in `~/.gemini/antigravity-cli/conversation_summaries.db` the columns `conversation_id` and
  `workspace_uris`. That file also holds titles and texts: they are not asked for. Whether another folder has the same name to Claude Code it sees
  by the names of the folders that lead there. A conversation that is no agent of yours is neither told
  nor written down. In the terminals that it opened itself it looks at the screen for a question that an agent waits with, and tells the hub the
  kind of it in one word.
- It never sends a path, the id of a session, what stands on a screen, or what was said in a conversation.
- It takes no command, no path and no free text from the hub: only which agent, the name of a new one, and words from lists that it made
  itself.
- It answers no question for you, and never adds an option that skips permissions. If you have set a CLI to skip them, no agent is opened
  in it until you allow that here: `anser-launcher set skipped-permissions on`.
- It never opens a conversation twice. If it cannot tell whether one is open, it does not open it.
- It closes nothing without your press, also when you have opened the same conversation yourself.

What is set on this host is the limit: the hub can ask for less, never for more. With `anser-launcher set remote-control off` no agent is
opened with Remote Control, whatever is chosen on the page. `anser-launcher` alone lists all commands.

## After a reboot

On a Mac and on Windows it starts when you sign in: nobody can open your agents before that. On Linux it starts with the host, if you
said yes to that at the setup (`loginctl enable-linger`). Without that, signing out of Linux also ends the agents that it opened. Signing out
of Windows always does.

## Known limits

- A script of yours named `claude` or `agy` that skips permissions counts as skipping them. What such a script calls in turn is not looked at.
- Windows may refuse for some minutes to tell what runs. Then nothing is opened, for it might be open already: press again a little later.
- It looks every half minute. If the host goes off right after a `/clear`, the conversation of before counts as cut off, and comes back with the others.
- Until it has looked, a message for a cleared agent goes into the new conversation. That one is told to leave it alone, and the agent gets it again once
  it is opened.
- A conversation made with `/branch` still knows the key of its agent and may say that it waits for messages. Once the agent is opened again, they all go
  to the agent.
- Windows, shut down and switched on again with its "fast startup": restoring after that has not been tried, only after a restart that was played.
- On Windows a `claude` that is a script of your own is not opened: only `claude.exe`, and what npm installs.
- On Windows Antigravity is not opened: who holds one of its conversations cannot be told there, so it could be opened twice.
- The folder of an agent is not guessed. Where it cannot be told, open the agent there yourself once, and from then on it is known. It cannot be told
  - where several have the same name to Claude Code, which keeps only letters and digits of it: `a-b` and `a b`, or two Chinese names of one length. Also
    when only one of them is left.
  - where the agent was in a folder below the root of a repository, or in another worktree: Claude Code lists only the root of the first one.
  - where a conversation of Antigravity has several folders, or none.
  - as long as a network drive does not answer, or macOS does not let the launcher read a folder above it.
- If a folder that Claude Code does not list is gone, and one with the same name to it is listed, that one is taken for it.
- A home folder that was copied to a second host brings its conversations along. If an agent is still open on the first one, and no launcher runs
  there, it could be opened on both: the agent is known by its conversation, and not by the host.
- As long as a network drive does not answer, the launcher may need up to 20 seconds to stop.
- An agent whose conversation goes on in a program (`claude -p`, the Claude Agent SDK) is listed as not open. It is not opened a second time.
- The background service of Antigravity (`agy remote-control`) did not mark what it has open before version 1.5.30, and an update does not
  replace one that runs. As long as such a one runs, no agent of Antigravity is brought back, and `anser-launcher status` says what to do.
- On Linux an agent gets what your shell exports, not what is set elsewhere for your desktop, as in `~/.config/environment.d`.
- Behind a proxy it needs Node.js 24.14 or newer.
- In WSL it lives only as long as a window of WSL is open, and does not start with the host.
- Antigravity does not keep model and effort with a conversation. What you chose on the page for an agent is used again; one that you opened
  yourself comes back with the model of your settings.
- Antigravity asks before it uses a tool of the hub, until you have said once in its terminal that it always may. An agent that waits for that is
  shown on the page.
- A session that was opened by hand and still asks its first question is known by how it was started. If that cannot be seen, and you press for the
  same agent at that moment, it could be opened a second time.

## Files

| | Mac, Linux | Windows |
|---|---|---|
| Program | `~/.local/share/anser-launcher`, `~/.local/bin/anser-launcher` | `%LOCALAPPDATA%\anser-launcher` |
| Settings, key, what it saw | `~/.config/anser-launcher` | `%LOCALAPPDATA%\anser-launcher` |
| Started by | `~/Library/LaunchAgents/anser-launcher-*.plist`, or `~/.config/systemd/user/anser-launcher-*.service` | your account's `Run` key in the registry; its folder stands in your `Path` |

`anser-launcher uninstall` removes all of it, and its key on the hub. Agents that are open stay open.

## License

Apache License 2.0. Parts come from Orca, MIT License, Copyright (c) 2026 Lovecast Inc.: see `licenses/orca.txt`.
For terminals on Windows it brings two packages along, both MIT License: node-pty of Microsoft (`licenses/node-pty.txt`) and @xterm/headless of
the xterm.js authors, with parts of Visual Studio Code (`licenses/xterm.txt`). One line of node-pty is changed: `lib/packages.mjs`.
