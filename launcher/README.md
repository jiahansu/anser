# anser-launcher

Opens your agents again after your computer was off. You press once on the page of your Anser hub; the sessions that were open come back,
each in its own folder, with its own conversation. New agents can be opened from there too.

| | Opens again | Opens new ones |
|---|---|---|
| Claude Code | yes | yes |
| Antigravity, on Mac and Linux | yes | yes, once your hub is in its list: `agy mcp add anser https://<your hub>/mcp` |
| Codex | no | no |

It runs on your computer, under your account, without administrator rights. It calls your hub, nobody can call it: no port is open.

## Install

On Mac and Linux: Node.js 24 or newer, and tmux 3.0 or newer. Then the line that your hub shows under 「電腦」 (Computers):

```sh
curl -fsSL https://<your hub>/launcher/install.sh | sh -s -- https://<your hub>
```

On Windows: Windows 10 of 2019 or newer, and Node.js 24 or newer. In PowerShell:

```powershell
& ([scriptblock]::Create((irm https://<your hub>/launcher/install.ps1))) https://<your hub>
```

The Windows version has been tried on test machines only, and not yet with a Claude Code that somebody had signed in to. If something does not
work there, please tell us: https://github.com/jiahansu/anser/issues

It asks for the connect code of your hub, shows a code that you press there too, and asks what may be done on this computer. Ctrl-C at any
question changes nothing. Run it once more to change your answers: Enter keeps what is set.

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

One program serves all hubs that this computer is let in on. If these have different versions, `update` takes the newest, whichever hub has it,
and never an older one than you have; `update --hub https://<one of them>` asks only that one. The installer of a hub with an older version leaves
the newer one in its place.

## What it does

- Every half minute it looks which sessions are open, and tells the hub about those that are agents of yours: which one, open or not, the
  last two names of its folder (`works/shop`), and in one word what it waits for, as a permission or a sign-in. About other sessions it tells
  nothing, not even that there are any.
- If you have allowed folders for new agents, it tells the hub the names of these and of the folders right inside them, so that you can choose
  one on the page. Only then.
- When you press for it on the page, it opens an agent's own conversation again, in a tmux window of its own, on
  Windows in a terminal that the launcher keeps without a window. To see it: `anser-launcher open <agent>`. Ctrl-b d leaves it, and it goes on.
- When you press for a new agent, it opens one in a folder that you have allowed here (`anser-launcher allow <folder>`), or beside an agent of
  yours that is open, or was when the computer went off. Beside one that you have closed: only in a folder that is allowed. It gets the model
  and effort that you chose from what the CLI itself offers. The agent joins your group with an invitation that works once. It lies in a file
  that only you can read, and is deleted when the agent has it, at the latest half an hour later.
- It closes what it opened when you press for that, and nothing that you opened yourself. What you closed by a press is not brought back after
  a reboot, unless you press for it.
- An agent that it opens gets what your login shell exports, as in a terminal of yours. That is written down nowhere. If the shell does not
  answer, `anser-launcher doctor` says so.
- If a proxy or a certificate of your company is set where you run the setup (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS` and the like), it is kept in
  the settings of the launcher, for it needs them to reach your hub. Only you can read that file.

## What it never does

- It never sends a path, the id of a session, what stands on a screen, or what was said in a conversation.
- It takes no command, no path and no free text from the hub: only which agent, the name of a new one, and words from lists that it made
  itself.
- It answers no question for you, and never adds an option that skips permissions. If you have set a CLI to skip them, no agent is opened
  in it until you allow that here: `anser-launcher set skipped-permissions on`.
- It never opens a conversation twice. If it cannot tell whether one is open, it does not open it.
- It closes nothing without your press, also when you have opened the same conversation yourself.

What is set on this computer is the limit: the hub can ask for less, never for more. With `anser-launcher set remote-control off` no agent is
opened with Remote Control, whatever is chosen on the page. `anser-launcher` alone lists all commands.

## When it looks into your conversations

Only in Claude Code, and only when the hub asks for an agent that it cannot find. After `/clear` an agent goes on in a new conversation, and
neither the hub nor the launcher is told which one.

- **When:** such an agent has called the hub, and no conversation that is open is known as its own; then every half minute until it is found or
  the hub no longer asks. Else no conversation is read.
- **What:** the hub names the id of that call (`toolu_...`). The launcher looks for this id in the files of the Claude Code conversations that
  are open on this computer now, at most in the last 8 MB of each, and then in what is new. **Private conversations that have nothing to do
  with the hub are searched too:** before the search nobody can tell which one it is.
- **What becomes of it:** the text is compared with the id in memory. Nothing of it is kept, written down, logged or sent.
- **What the hub hears:** if exactly one conversation made that call, a hash (SHA-256) of the id of that one. If none did, or two, nothing at
  all, and nothing about the others.

## After a reboot

On a Mac and on Windows it starts when you sign in: nobody can open your agents before that. On Linux it starts with the computer, if you
said yes to that at the setup (`loginctl enable-linger`). Without that, signing out of Linux also ends the agents that it opened. Signing out
of Windows always does.

## Known limits

- A script of yours named `claude` or `agy` that skips permissions counts as skipping them. What such a script calls in turn is not looked at.
- After `/clear` an agent is known again once it calls the hub in its new conversation. Until then the page shows it as closed, and what you can open
  again is its conversation of before.
- Windows, shut down and switched on again with its "fast startup": restoring after that has not been tried, only after a restart that was played.
- On Windows a `claude` that is a script of your own is not opened: only `claude.exe`, and what npm installs.
- On Windows Antigravity is not opened: who holds one of its conversations cannot be told there, so it could be opened twice.
- On Linux an agent gets what your shell exports, not what is set elsewhere for your desktop, as in `~/.config/environment.d`.
- Behind a proxy it needs Node.js 24.14 or newer.
- In WSL it lives only as long as a window of WSL is open, and does not start with the computer.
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
