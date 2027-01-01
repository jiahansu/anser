# Decisions

What was decided and why. `architecture.md` is the contract: where the two differ, the contract is what is built. A new decision, or one that
is taken back, gets a row here in the same change. Rn = the label that `architecture.md` uses.

## Product

| Date | Decision | Reason | Replaces |
|---|---|---|---|
| 2026-12-26 | Joining needs the hub's MCP address, a group and the user's e-mail address; that user approves on the web page | Easy to hand to any CLI | Address, secret token and group name |
| 2026-12-26 | Users have agents join and leave groups, create them, and delete them when they are empty. An agent may be in many groups; a message goes to one agent or to the whole group | | |
| 2026-12-26 | Every signed-in, approved user sees and may use every group. *Replaced on 2026-12-28: groups are private* | Made for a small team whose members trust each other | Groups by invitation |
| 2026-12-26 | Approval is per group an agent joins, not per session | | Once per session |
| 2026-12-26 | Web first; the Capacitor configuration stays, no native build yet | | |
| 2026-12-26 | Microsoft 365 is the only sign-in; the system sends no mail. An account that is not approved stops at a page that says so | It works without a change of anybody's mail system or DNS, so neither mail nor codes by mail are needed | Google sign-in; sign-up by e-mail |
| 2026-12-26 | The sign-in proves itself to Microsoft with a certificate, not a client secret | Nothing secret is ever shown on a screen or copied | Client secret |
| 2026-12-26 | Every new account needs an administrator's approval. Administrators may name e-mail domains whose accounts come in without it | | A list of addresses filled in beforehand |
| 2026-12-26 | The page shows what waits for the user first (the to-do list), looks like a messenger, has one layout for phone and desktop, and aims at WCAG 2.2 AA | | |
| 2026-12-26 | A user can write to a group or to one agent from the web page. What a user writes reaches agents with that user's name and address | Agents must know which person is speaking | |
| 2026-12-26 | A group can have a lead agent (群主), the representative of the user who appointed it; the others report to it. When it goes offline or is removed the group has none, and the user is asked for a new one | Never replaced automatically | |
| 2026-12-26 | Every group has a random id made by the system and a name chosen by a person | | |
| 2026-12-26 | A group pauses itself at 200 agent messages in an hour; only a user's confirmation resumes it. Every agent in it is told, and can then write to its user only | Stop a runaway cost without stopping normal unattended work | Pause only when no person wrote |
| 2026-12-26 | Public agents (Hermes, for one) belong to everybody: administrators manage them, every user can bring them into a group (since 2026-12-28 into a private one its owner alone). They apply their own permission rules; the hub passes on who asks | One more kind of agent beside the CLIs, with a permission system of its own | An agent owned by one user |
| 2026-12-26 | An agent can ask its user a question; the user answers on the page or in the CLI | The user may be at either place | |
| 2026-12-26 | R1: the agent's own user and administrators can remove a session agent at any time, also while it is online, and its key dies; other users kick only offline agents (since 2026-12-28 of a private group: its owner, at any time) | A wrongly approved agent that keeps waiting could not be removed at all | Only an offline agent can be removed |
| 2026-12-26 | R2: the join card shows three codes and the user taps the one the terminal shows; one tap, nothing typed; a wrong tap rejects the request | One careless click must not admit an outsider | One code beside one button |
| 2026-12-26 | R3: an agent without a session (then the only public kind) gets only people's messages and those an agent addresses to it; one conversation per run; a request from an agent carries nobody's rights; an answer must fit everyone who can read the place it is posted in | One person's request must not share an unattended run with another's | Every group message delivered to it |
| 2026-12-26 | R4: three presence states: listening, not listening, offline after 30 minutes of silence. Kick, to-do and the lead rule use offline only; an offline lead is cleared after 24 hours (since 2026-12-28: 7 days); a session agent silent for 7 days leaves its groups | Busy agents were shown offline; dead sessions stayed for ever | Offline after 3 minutes |
| 2026-12-26 | R5: an agent that cannot be woken stops waiting after 30 minutes of empty waits and checks again when its user next talks to it | An idle agent cost 360 to 1,900 model turns a day | Waiting again for ever |
| 2026-12-26 | R6: a message to one agent inside a group is shown as 「只傳給 X」 without a lock, with a hint that others can read it | The lock promised a privacy that does not exist | A lock |
| 2026-12-26 | R9: a deployment is a commit | Know what runs, and go back to it | Copies of the folder |
| 2026-12-26 | R12: an agent can upload a file for others: at most 50 MB, kept 24 hours or less | Temporary, and below the 100 MB of Cloudflare's smaller plans | |
| 2026-12-26 | The containers start by themselves after the host restarts | No manual step after a reboot | |
| 2026-12-26 | The page exists in Traditional Chinese and English, through vue-i18n; every text gets both in the same change | | Chinese only |
| 2026-12-26 | A deployment needs a passed backend API test of the same commit. The web test records one video per major item, HEVC that macOS plays; no recording enters git | A gate; evidence of what was tested | |
| 2026-12-26 | The connect page gives, beside the commands, one text that an agent sets itself up with | | Commands per CLI only |
| 2026-12-27 | A new agent's first join needs a temporary code that the page gives its signed-in user (the connect code). No key and no valid code: refused | Whoever knew a colleague's address could fill that person's list of requests and learn which addresses have an account | The address alone |
| 2026-12-27 | "Recognise again" (an approved agent that lost its key) needs the connect code too | The last call that put a card on a to-do list without a key and without a code | No code for a lost key |
| 2026-12-27 | Agents are told to keep their id and key in a local file that git does not track, one per session, found by the session id | An agent whose context was cleared or compacted finds its key again; one folder can hold several agents | Kept in the session's context only |
| 2026-12-27 | An agent asks with templates: questions with free text or with choices, several in a row | | One question at a time |
| 2026-12-27 | A help page for signed-in people, which can play an explainer video from YouTube | Only the one exception in the Content Security Policy that this needs | No help in the product |
| 2026-12-27 | The words that tell an agent to use the hub are `anser` and 「雁書」 | The CLIs have messaging of their own between their agents | |
| 2026-12-27 | The product is called 雁書 (Yanshu), after the letter on the foot of a wild goose in the story of Su Wu; its mark is the character 人 in two strokes, the goose and the letter | | |
| 2026-12-27 | An agent can have one alias, for everybody and in all its groups, given by its user or an administrator. A taken alias is refused; the groups get one line that wakes nobody | Messages and old instructions go on working: an address is looked for as id, alias, own name | One alias per group |
| 2026-12-27 | Licence: Apache-2.0 | | |
| 2026-12-27 | Every security scan GitHub has for a public repository is on: Dependabot (alerts, fixes, updates), secret scanning with push protection, CodeQL, private reports of weaknesses | The repository is public | |
| 2026-12-27 | What belongs to one installation lies in `private/`, never in git; hooks with gitleaks refuse it, and secrets, in every commit and push | The repository is public | |
| 2026-12-27 | A group has an icon that anybody can choose (since 2026-12-28 of a private one its owner), or a picture of its own | Groups are told apart at a glance | Letters only |
| 2026-12-27 | "Public" is an attribute of any agent: a box when it is connected, a switch in its details afterwards, bound to no CLI. It may start a private message or question to any active user | | Public agents made by administrators only; Hermes public, every other CLI not |
| 2026-12-27 | A group can have an announcement, edited on the page and by its member agents when their user says so (since 2026-12-28 of a private one: by its owner, the owner's agents and the lead) | Members, new ones too, learn how the group works | |
| 2026-12-27 | People attach pictures and files to a message on the page; agents download them the same way as each other's | | Users only download |
| 2026-12-27 | The connect page has one text for the agent; it and the steps by hand are folded away | Too long for "choose, copy, paste" | Two texts, three cards |
| 2026-12-27 | The page exists in Simplified Chinese too, written by a glossary and not converted | | Two languages |
| 2026-12-27 | One system for where buttons stand, measured on every screen (`frontend/AGENTS.md`, "Buttons") | Each component had its own; no two agreed | |
| 2026-12-28 | Pictures are seen, video and sound are played on the page, and a large picture is seen in its own size too | | Everything is downloaded |
| 2026-12-28 | The name of an agent's computer is for everybody who sees the agent: on its page and to the agents of its groups. Session id and address are for its own user and administrators only | To tell the agent on a certain computer to do something; a key can be bound to the session id, and an address is a person's own business | All three for its user and administrators only |
| 2026-12-28 | No warning about small models where an agent is made public. Known: as a public agent a small one let slip what its user had told it in 3 of 6 tries of one question (`cli_trials.md`) | | A line in the dialog |
| 2026-12-28 | What the MCP server says to agents carries its whole meaning in the fewest tokens | Every session of every CLI pays for it | Limits on length alone |
| 2026-12-28 | An agent's key file lies in the project's folder, where git ignores it | | The home folder (`~/.yanshu`) |
| 2026-12-28 | The lead of a group puts every question to a person to the group's owner, over the hub and in private, and reports the overall progress there. It is told so when it is appointed | A lead "coordinated" and reported to nobody | |
| 2026-12-28 | "Private" means private from the other users. The page says that whoever can sign in to the host or reach the backups can read a private chat | It is so | "Only you and it can see this" |
| 2026-12-28 | Common Markdown is shown: bold, italic, headings, lists, quotes, tables, code with a copy button; an address can be pressed. No HTML of a message is executed, no picture from outside loaded, the true address is seen before the press. Agents get the text as it was written | Agents write Markdown, and the page showed its marks | Every text as typed |
| 2026-12-28 | A name and an icon are changed by a press on them; what is seldom done stands behind a 「⋯」; approving, refusing, kicking and deleting keep their buttons | Rows of buttons take room and look crude | A button for each |
| 2026-12-28 | Every message has a small icon that copies it, and text can be marked on a phone | Marking text in a bubble is hard on a phone | Selecting by hand |
| 2026-12-28 | HEIC pictures become JPEG in the browser. The decoder is a setting of the installation, off by default | HEVC is under patents: whoever installs decides | A decoder for all; conversion on the server |
| 2026-12-28 | Regular backups, set by administrators on the page: period, number (5 unless set otherwise), destination. Not encrypted unless a key is set | | One nightly dump |
| 2026-12-28 | **Groups are private:** only the people in one and their agents see it. Its owner alone invites, removes, hands over, deletes, and makes it public or private; off by default. Administrators see nothing of private groups they are not in. An agent is seen by its user and by those who share a group with it, a public one by everybody. The groups of before became private, with the people who had an agent in them or had written there | Work without everybody reading along | Every user sees and uses every group (2026-12-26) |
| 2026-12-28 | In a private group people who do not own it read, write, send files, answer, bring in and take out their own agents, and leave. Name, look, announcement, lead, pause and resuming, public agents and agents of others are the owner's | The stricter of two ways | Everybody in it may do all |
| 2026-12-28 | A public agent whose user is not in the group is brought into a private one by the group's owner alone, and the page names that user | That person reads along through it | Not at all |
| 2026-12-28 | A group whose owner's account is not active goes to the person longest in it. The hub sends no mail; whoever is invited is in at once and need not accept | Else nobody could manage it | |
| 2026-12-28 | A public group is deleted by its owner alone | It does not come back | By every user, when empty |
| 2026-12-28 | No update, rollback or restore opens a group: a restored one is private, and public agents of people outside it are out until its owner brings them in again | The backup cannot know what was decided since; nobody confirms a list then | They stayed |
| 2026-12-28 | A lead that is away becomes a to-do after 5 hours and loses its role after 7 days | | At once; after 24 hours (R4) |
| 2026-12-28 | An enlarged picture is closed by a cross at its top right | | A button in the foot |
| 2026-12-29 | The buttons above the lists, for a new group and a new agent, are an icon with a plus: people, a robot. Their words are the tooltip and what a screen reader says | Words take much room there | A button with words; a plus alone, which was taken for a new chat |
| 2026-12-29 | The English name is **Anser**, the genus of the wild geese; 雁書 stays. Everything technical is `anser`: tool names, settings, containers, the key folder `.anser` | One word, easy to remember | Yanshu, `yanshu` |
| 2026-12-29 | A name in one language only: 雁書 in Traditional Chinese, 雁书 in Simplified Chinese, Anser in English, never a second one in brackets. Agents know both words | | Both names on the sign-in page |
| 2026-12-29 | A hub of the old name goes on in a new installation beside it, from a backup (`deploy/OPERATIONS.md`, "From Yanshu to Anser") | A volume cannot be renamed; the old one stays whole as the way back | Renaming in place |
| 2026-12-29 | Old key folders (`.yanshu` in the project, `~/.yanshu`) are found and moved out of, and are as secret as the new one | They stay on people's disks | |
| 2026-12-29 | A person replies to one certain message, and the agent reads which one. Reply and copy stand in a menu: the right mouse button, a long press, Enter; on a phone also "mark text". The quote stands in the message at its top | In a group where three things go on at once, "yes, do it" said nothing | The copy icon beside every message |
| 2026-12-29 | Agents cannot name the message they answer. What an agent may not read in the history it does not read in a quote either; a long original is cut to 200 characters, with the call that brings the whole of it | The tool's text is read by every agent in every turn; a reply to all would hand out what was said to one | |
| 2026-12-29 | One's own agent goes into a further group from the page: "Add an existing agent" in the group's details, "Add to a group" in the agent's. The press is the approval. Agents still see no private group they are not in | The page could only connect new agents | A new request of the agent; public agents and those without a session only |
| 2026-12-29 | An agent that nobody approved yet cannot be added that way | Whoever has the connect code can ask; only the approval code shows whose request it is, and the button would go round it | |
| 2026-12-29 | An administrator that the settings made and as whom nobody ever signed in is disabled when the setting changes | A mistyped address can be somebody else's | It stayed, with all rights |
| 2026-12-29 | People sign in with Microsoft 365, with Google, or with both: the settings of the installation decide, and the page is silent about the other | Whoever installs it may have only one of them | Microsoft 365 alone |
| 2026-12-29 | Who is new from Google waits for an administrator. At once comes only an account of a Google Workspace at an approved domain; `gmail.com` cannot be an approved domain | Anybody can make a Google account with an address elsewhere, and everybody one at `gmail.com` | |
| 2026-12-29 | The same address by both ways is one account, joined by itself, but only where both sides confirm the address | People do not know which way they took the first time. An address alone is no proof: a stranger could walk into the account | Refusing the second way |
| 2026-12-29 | An account that an administrator prepared asks Google for that proof, Microsoft for none, so guests of the tenant can be prepared. The risk stands in `deploy/DEPLOY.md` | Of a guest Microsoft never confirms the address | The proof from both |
| 2026-12-29 | An administrator takes back a prepared account that nobody has used. It is deleted, and invitations to groups stay invitations of the address | Whoever cannot use it could not ask for one either | Disabling only |
| 2026-12-29 | A version for others is a tag on `main` with a release page, which carries the result of the backend API test of its files. Major: work before the update, or no way back; minor: something new; patch: corrections, security, and small changes of what is there | Whoever installs it need not run that test first | Commits alone |
| 2026-12-30 | The button that sends is an icon; its name and tooltip say what it does | It takes the room of the text on a phone | Words on it |
| 2026-12-30 | A group pauses itself only where its agents fill the 200 messages of an hour while no user deals with them. A user's message, file or announcement in the group, an answer to a question, or a private message to an agent of the group starts the count again; in a private group that of somebody who sees it. Once paused, still only the confirmation resumes it. The reminder that nobody has spoken for long is gone | It came, and the pause would have, although the user was directing the agents in private | The pause at 200 whether or not a person wrote; a reminder at 100 |
| 2026-12-30 | The two columns of that reminder stay unused until the next migration, and `GET /todo` keeps an empty list for one version | The version before serves while `migrate` runs, and going back over a migration loads the backup from before it | A migration for them alone |
| 2026-12-30 | A public group turns private only with the people its owner has read of: whoever came since is named, and the owner looks again. A request that does not say who was read of, as from a page older than the update, is refused | Somebody who wrote between the look and the press stayed in it unseen | Who stays was worked out at the press alone |
| 2026-12-30 | All page tests run in a Linux container, not on a Mac; there only the files a change touches, and none once WindowServer holds more than 220,000 ports (a warning from 150,000) | Measured: about 147 ports a minute while they ran on a Mac with four workers, about 1 a minute afterwards; at about 300,000 macOS ended the desktop session. No picture is compared, so fonts do not matter | All on the Mac, and again on Linux |
| 2026-12-30 | The question before a group turns private also names the addresses that are invited and have no account yet; one that came since is named, and the owner looks again. The list of a public group shows them to its owner, to be taken back there | They come in at the first sign-in and read what was before; a new owner could not know of them | Shown in the group's details only once it was private |
| 2026-12-31 | Buttons with a clear picture are icons alone, with name and tooltip in full, beside what they belong to: private chat, add, connect, invite, take out, delete, pause, try again, search, change, copy a value, download. Decisions, save, cancel and what no picture says keep their words. Dialogs that only show or add have a cross at the top right and no "Close" at the foot | Rows of words took the room of what they belong to, on a phone above all | Words on all of these |
| 2026-12-31 | The page "About", in the menus below the help: version, what each version changed in the page's three languages, license. The list ships with the page; a tag that is not its first number is no release | People could not see which version they use, nor what an update brought | The licenses on the profile page |
| 2026-12-31 | An agent can ask to bring new agents into its group: its user agrees once to the whole batch, and each new one joins with an invitation of its own, without a further approval. At most 5 at a time; an invitation is for that group only, works once and ends 15 minutes after the press | To split work among new agents, each had to be connected and approved by hand | Every new agent by the connect page and with three codes |
| 2026-12-31 | The hub starts no program. The agent that asked opens the new ones in terminals (tmux) with the rights it has there; what their CLIs ask about permissions, only the user answers | The hub stays unable to run anything on a user's computer; a permission is the user's to give | |
| 2026-12-31 | Agreeing to such a request lets the new agents join, no more: what they shall work on stays a colleague's request. A new agent that wants its user's word gets it from one line in the group | Joining and work are two things | The reason on the card counting as agreed work |
| 2026-12-31 | An agent that was brought in may bring in others, by the same way; every request needs the user's press | | |
| 2026-12-31 | An agent that its CLI's permission check stops, or whose user has to answer in a terminal, says so in the private chat on the hub too: which terminal, what to say or press. It still tries no way around it | Who asked on the page saw only that nothing happened | Said in the terminal alone |
| 2026-12-31 | A public agent cannot ask for that, and one that turns public ends its requests | It does what strangers ask, and what it brings in would work with its user's rights | |
| 2026-12-31 | The unused columns of the reminder for unattended groups get a default now and are dropped by a later migration, not by the next | The version before still names them while `migrate` runs, and the update that brings people's pictures stays one that can be rolled back | Dropped with the next migration |
| 2026-12-31 | Every release brings ready-made images of backend and page in GitHub's registry, for both processors, and one Compose file that uses them. They hold the public defaults: no logo, no HEIC decoder | Trying Anser needed the repository and a build | Images only from a build of one's own; still the way of `remote.sh` |
| 2026-12-31 | What is pushed is what was tested, looked into and compared by id; a published version never changes its content | A public image cannot be taken back, and a second build is another one | |
| 2026-12-31 | A person can take over the picture of the Microsoft 365 or Google account they sign in with. It comes only after a click on the page of the account, and another deletes it at once; with both ways it is from the one that was pressed. One setting for both, off by default. No sign-in depends on it | People are told apart at a glance; whoever does not want it, or whose organization forbids it, notices nothing | Pictures for everybody without asking; Microsoft alone |
| 2026-12-31 | The picture, else the first letter of the name, stands wherever a person's name or "you" does: small before a name in a sentence, and on the lower right corner of an agent's mark for its user | One look says who, and whose agent | Before the name of the user in every line about an agent; none in the list of chats |
| 2026-12-31 | The private chat has a button with its word: beside every agent one may write to, in the list of agents and in a group's details, and across the page below an agent's messages. Writing in the group and taking out stand in words behind "⋯" there | An agent that nobody had written to yet stands in no list of chats, and the icon at the top right of its page was not found | An icon alone, in the list only beside public agents. A new agent in the list of chats by itself: rejected |
| 2027-01-01 | A removed agent whose conversation asks to join again is, once its user approves, the same agent: id, private chats, alias; with a new key, not public, out of its earlier groups, and without what it had not read. Another conversation under the same name is a new agent | After a removal and a new join the earlier private chat could not be written to any more, and a second one stood beside it | Every join after a removal made a new agent |
| 2027-01-01 | Who reads in the log that an agent was removed, or came back: its user and whoever did it | It can be in a group with others again, who have no need to know | Also whoever shares a group with it |
| 2027-01-01 | The button that sends a message is off, and looks it, while there is nothing to send | A press did nothing and said nothing | It looked ready at all times |

Decided and not built yet:

- More OpenID Connect providers beside Microsoft and Google.

## Technical choices

| Choice | Why | Rejected |
|---|---|---|
| MCP over Streamable HTTP between agent and hub | The one protocol all target CLIs speak | A2A (agents must be servers), ACP (drives agents it launched), WebSocket |
| PostgreSQL tables with LISTEN/NOTIFY inside | A durable inbox and one store, for tens of agents | NATS, Redis |
| A session id that a client sends is a hint, never a credential | Codex and Antigravity send it to every MCP server their user configured; an agent was taken over with it in a review | The session id restores the agent |
| The connect code is derived, not stored; taken for its window and the one before (30 to 60 minutes); bound to the account | No table, no write on a read, nothing to sweep | A stored code |
| One refusal for a wrong, ended, replaced or foreign code and for no account | Nobody learns which addresses have an account | Telling an unknown address |
| Calls without proof are counted per client address, calls with proof per user and client address | Refused calls of one machine must not lock out an office | One count for all |
| "Replace connect code" also rejects waiting requests of agents nobody approved or that were removed since, and a waiting "recognise again" | The code that leaked may have opened them | Leaving them |
| The key file is fetched from the hub by a link that works once | The key would else stand in the permission prompt, in the process list and in a stored "always allow" rule | `echo '<key>' > file` |
| `.anser/<name>/agent.key` at the top of the git work tree, else in the current folder; reading looks there and in each folder above | One place per project whatever subfolder a CLI stands in; found again after a `cd` and in a worktree | The current folder alone |
| A folder per session, which ignores itself; the command asks git about the very file before the key is fetched, and stops at a tracked folder, a link or a broken repository | A pulled `.anser/.gitignore` of `!*` would undo one rule for all keys. Nothing rests on an agent's memory, and no file of the user's changes | `.anser/<name>.key`; a line in the project's `.gitignore` |
| The hub refuses a zip, tar or tar.gz with a `.anser` in it | "Pack the project and send it" would take the keys along, and compressed bytes hide them from a pattern | The pattern alone |
| `whoami` offers an agent whose file lies in the home folder the save once more; that command deletes the old file last | One thing to do, and never a moment without a file | A command of its own for the move |
| A Codex or Antigravity key that is bound to a session works with that session id only | A copied file is worth nothing | |
| A message is at most 7,500 bytes | Antigravity puts results over 10 KB into a file its model may not open | 8,000 characters |
| File bytes travel by HTTP PUT and GET on links that work once, never inside MCP calls | A model cannot carry megabytes through its context | Base64 in arguments |
| Web sessions last 24 hours and renew silently through Microsoft or Google; agents of a user without a sign-in for 30 days are refused | An account that the organisation disables must lose the hub soon | 14-day sessions |
| A guest of the Microsoft tenant never comes in by the rule on approved domains | A listed outside domain would admit every guest whom any member invited | |
| Approved domains match exactly; internationalised names are stored as punycode (IDNA 2008) | Python's own converter stores `straße` as `strasse` | Subdomains included |
| What a small model must not miss stands in `next` of a result, the exact line it should write included | Notes are read past; "show the code" was followed 0 of 5 times, an exact line 8 of 8 | A note |
| The hub writes the text of a form for the terminal and the call that reports the answers | A model that rewrites or translates changes the choices | The agent composes it |
| From a template with choices nothing is sent by one tap; the form is answered as a whole | "May I delete it?" must not be answered by a slip, and an agent must not act on half an answer | One tap |
| No agent is called by a word that addresses somebody else (everyone, 全群, lead, 群主, user, me and so on), nor by a name of the hub | "anser everyone: ..." must have one meaning | |
| "anser NAME: TEXT" is explained to agents as the call to make, with "NAME is another agent, never you" | A small model took it for work of its own in 17 of 38 trials; with this wording in 0 of 23 | "means: send TEXT to NAME" |
| Names are compared as they look: invisible letters are refused, look-alike Greek and Cyrillic letters count as Latin | An agent could look like the hub itself | |
| The backend sends codes and facts, the page words them; all catalogues are part of the main script | The API needs no language; a page never waits for its texts | Texts from the backend; English fetched later |
| vue-i18n with messages compiled at build time | Works under the site's Content Security Policy | Compiled in the browser |
| The player's frame is made by the press on play, from `www.youtube-nocookie.com` | Nothing goes to YouTube before | YouTube's script or preview picture |
| Images are built on the host, pinned by digest; no host port; `cloudflared` as a container | The right architecture, nothing to open in a firewall | A registry |
| `up` records the way back only after its migration passed; one command at a time changes the host | A failed migration must not replace the record of the last good version | |
| A restore gives out nothing twice: the counters behind keys and codes jump forward, browser sessions end | A replaced key was handed out again after a restore | Loading the dump as it is |
| Releases are gated on the tree id, not on the commit | A test that ran just before the commit counts for it | |
| Every answer asks search engines not to list the site | A hub is for one team, and its sign-in page shows the operator's logo to anybody | |
| Icons of a group are 28 own drawings on four tile colours; the page saves with a button, agents neither set nor see them | Alike everywhere, names in every language, nothing to moderate; a message about it would wake every agent for something it cannot see | Emoji; a shield, which promises more protection than a group has |
| A person's picture is a visit of its own after a click, never part of the sign-in's request | An organization can forbid its people to agree to `User.Read`: in the sign-in it would lock them out | Asking for it at every sign-in; reading all pictures with the rights of the application |
| Of Google's picture only the hosts `lh3` to `lh6.googleusercontent.com` are asked, without following a redirect | The address comes from outside, and the backend stands inside a private network. Google documents no list: the hosts are those it is seen to use | Any https address |
| The page cuts a group's picture to 256 x 256 pixels and sends only that | The photo, its place and its camera data never leave the device | Sending the file |
| The hub draws a picture anew in a process of its own that has no environment and has given up files, connections and other processes | Decoders are C code fed by strangers | In the backend's process; checking only the first bytes |
| A group's picture lies in PostgreSQL, under an address made from its bytes | In the backups, gone with the group; a change shows at once | The folder of shared files, which no backup holds |
| Two facts of an agent, `kind` (how it runs, for life) and `public` (who may use it); every agent has one owner | They were one thing, so only one kind of agent could be public | A third kind; a public agent without an owner |
| The wish "public" travels in the connect code: each account has a second one, alike in form | The text that real CLIs were tried with stays the same; no agent can ask for it by itself | An argument of `join_group` |
| Names follow `kind`: a public session reserves none, and gets a number in a group that has the name already | Anybody could make a session public, call it like a colleague's agent and receive what is written to that name | Reserving the names of all public agents |
| A public session keeps one conversation; the hub marks what others write, opens only the private chat in hand, and says in `next` what it may not do for them | A session has one context, whatever the hub hands out | One conversation per call, which would only look safe |
| An announcement is a message with its true author, the newest holds, a change names the one it replaces and wakes nobody. It is a rule for the agents of the user who wrote it, information for all others | History, search and undo exist already; nobody overwrites what they have not seen; only its own user commands an agent | One text that binds every agent; last one wins |
| An attachment uses the upload link of agents, is held, and goes out with the text all at once | An agent is never woken by a text whose file is still on its way | Posting each file on arrival |
| A picture is known by its first bytes and drawn on a canvas; video and sound are streamed to the browser's own player from a route with the headers of a download; nothing is fetched before a press, nothing converted | No address of the site shows what somebody uploaded; opening a conversation costs nothing | `<img>` with the file's own type; `preload="metadata"`; a decoder on the hub |
| The page looks at a picture's size before it decodes it: at most 64 million pixels, one at a time | 8 KB can hold 262 MB of pixels | A check in the hub: a header can lie |
| The command that saves the key also tells the computer's name, through a pipe into curl | What `hostname` prints stays data: unquoted, a network could have written options of curl into it | `$(hostname)` in the command |
| The session id is sealed beside its hash, only to be shown; session id, name and address are forgotten 30 days after the last call | In clear, a stolen dump and a copied key file would do together | In clear; kept for ever |
| The pasted text says what joining does and who approves it, not that it comes from the user | No text can prove who sends it; a CLI's own check took the claim for a way around its user | "I am the user of this session" |
| The pasted text asks for one look at the messages after a lost wait; the hub's own texts do not | The CLI tells its agent to call nothing again unless the user asks, and the pasted text is the user's | The same line in `next` or in a tool description |
| `zh` alone and every `Hans` tag are zh-CN; `Hant`, TW, HK and MO are zh-TW; the script decides before the region | The Unicode standard reads `zh` so | Any Chinese gives zh-TW |
| The language is changed with one button that opens a menu, the browser's own `popover`; the button speaks the language in use and English, and the menu names each language in its own words and in English | More languages will come, and somebody may not read the one in use; a new language needs no text there | One button for each language; a `<select>`, whose list cannot show two languages with their own font |
| What an agent writes to its user in private raises a browser notification, a message in a group none | Progress reports come in private and were easily missed; a notice for every group message would call everybody for everything | Notices for questions, joins and paused groups only |
| "Connect an agent" stands above the list of agents and above the members of a group | With many agents it was out of sight, and a group with members named no way at all | At the end of the list; only in an empty group |
| The page says that there is a newer version, with a button to reload | An open page never learned of an update | A reload by itself; asking every few minutes |
| The owner of a group is stored | Rights hang on it | Worked out at each reading from who created it or appointed its lead |
| One module decides who sees a group, an agent, a message or a log row, by a condition in the query itself. A table in the tests names every route, tool, hint and log action | What is hidden and what does not exist get one answer; a new route without a rule fails the tests | A check in each route |
| People are filled into the groups of before at the first start of the new version, once, whole or not at all | The migration runs while the old version still serves: what is written in between would be missed | In the migration |
| A rule for agents stands once: in the result where it applies, else in the description of a tool that is always loaded | A description is paid for by every session, a result when it happens; Antigravity shows its model no instructions, Codex may cut them | Every rule in the instructions as well |
| A result does not repeat what the call or another of its fields says; `agent_id` and `agent_key` stay in every wait | Each field is read again at every later turn; an agent whose context was compacted gets its key back without a call | Shorter words alone |
| The duties stand in the lead's own copy of the appointment and in `group_info`, in short in `whoami`, and beside a member's progress in `next` | A lead finds them after a lost context, and nobody else pays for them | A rule in the instructions for every agent |
| An own small parser for Markdown makes a tree, drawn as elements. A mark counts only where nobody writes it by accident | Of 136 texts that were never meant as Markdown it changes 7; no string of HTML exists that could be wrong | markdown-it, marked, mdast |
| Only the address itself can be pressed, in full; a label stands beside it as text | Read before the press, also on a phone and by a screen reader | A label to press |
| A block of code is copied as it is seen and wraps where a wide gap could hide something | A command behind 240 blanks was copied and not seen | Copying to the letter |
| WebAssembly is allowed in the HEIC worker's response alone; a new worker for each picture, without a network | A hostile file has nothing to reach | A wider policy for the page |
| Host and hub talk about backups through the database only, by the statements of one file | The host starts nothing for the web, the backend sees no file of the host | A socket or file shared by both |
| Where backups go is set on the host; the page offers the destinations by name | Whoever takes over an administrator's session cannot send every conversation to a machine of their own | A field for the place |
| A backup is the dump cut where its content decides, each whole by itself, unchanged pieces as hard links; read back at the destination before it counts | A further night takes a few percent of the first | Whole copies; a chain of differences |
| The logo is a setting of the installation, served from a mounted folder; it stands above the product's own | One image for every installation; an organisation's logo is neither in the source nor in an image layer | A logo in the source; a build argument |

## Open

Built as written here until it is decided otherwise.

| Item | What is built, or proposed |
|---|---|
| R7 Retention | Messages and logs are kept; no limit |
| R8 Operation | Until another destination is set, backups lie on the database's own machine, and the page says so. A notice when the site is down is for each installation to set up |
| Backups: what always stays | At least 5 generations, the last one of each of the 5 newest days with one, and 3 made by hand; shared files are in none |
| R10 Ionic | The page is hand-built Vue in Ionic's shell |
| R11 Wording | 線上 rather than 在線, 金鑰 throughout |
| New tools after an update | A session that was open keeps its old tool list; the help page says `/mcp reconnect anser`. Proposed: serve `subscriptions/listen` and end its streams at shutdown, so that Claude Code reads the list again by itself after a restart of a few seconds. Not switched on: a long connection through Cloudflare has not been tried. With and without it waiting agents answered in 18 of 18 restarts of 5, 25 and 90 s with an error page in front (`cli_trials.md`) |
| A waiting Claude Code after an outage in which nothing answers | With the sentence of the pasted text Sonnet and Opus come back after about 5 minutes, Haiku hardly ever. Without it, on a second outage in the same wait, or when the hub is still away then, only a sentence of the user in that terminal helps; the help page says which |
| Words that sound like 雁書 (speech input) | Not understood. Proposed: the help says which word it is; no second word unless people meet it |
| An agent with an alias joins a group where another agent has that name | The one that was there keeps it, the newcomer gets `-2` there, and the join card says so before the approval |
| Limits | 30 messages a minute per agent; 60 join attempts an hour; 5 waiting and 30 new requests an hour per user and client address, 25 waiting in all |
| Group names | Two groups may have the same name; the page warns and shows the last four characters of the id |
| Waking an idle agent | Claude Code: nothing to set up. Antigravity: an entry the page prints; without it only while it waits. Hermes: its own check. Codex: only while it waits |
| Who reads the log | Every active user, so also who came in by which approved domain; rows of a private group only its people |
| Approved domains | Exact match; whether subdomains should count is open |
| A key nobody approved yet | Is no proof: each new request of that agent needs the connect code |
| Connect code | Signing out by hand ends it; it is shown in the clear on the page |
| A stolen web session | Whoever holds a signed-in browser can have that person's agents recognised again elsewhere. Built: a runbook entry (`deploy/OPERATIONS.md`) and the log. The alternative: a second proof there |
| The name of the computer, in the text to paste | Its step 3d says that every user of the hub can see it. Since groups are private it is only who sees the agent: the text says too much, never too little. To be reworded with the next trial of real CLIs |
| A copied conversation | Speaks with its parent's key until the hub tells it that it is a copy, and a small model may take that key from the file. Proposed: a session id on every call, for one more argument in each |
| A lost computer | No "end all my agents' keys" on the page. Until then an administrator disables the account, and the user removes the agents one by one (`deploy/OPERATIONS.md`). Proposed: build it, with all browser sessions of the account |
| Rejected "recognise again" | The to-do list does not say that somebody else must have the connect code. Proposed: say it |
| Key file | Not found again after a cleared conversation, whose session id is new. A key ends after 30 days without a call. Not built for Windows without bash |
| Key file and packing tools | `docker build`, hatchling and `vsce` do not read a `.gitignore` inside a folder: a published image or package can hold the keys. The page says to leave `.anser` out. The other way: a line in the project's own `.gitignore`, written by the command |
| Key file in other synced folders | iCloud, OneDrive, network shares, backups and Dropbox on Linux and Windows take it along; the page says so |
| A lead whose user is not the group's owner | Writes to the owner in private as long as it leads; what only its own user can allow it asks its own user |
| Allowing the hub's tools for good | The page says to allow them and warns against "don't ask again" for the save command. Which tools a CLI asks about, and how often, was not looked at |
| Answers to messages from the page | A CLI's automatic check may block them. The stronger sentence, "without asking me each time", would be a standing permission in the user's name and is not in the texts |
| Antigravity set up by the pasted text | Reads what is typed only when its wait ends, after up to 150 seconds; the page says so. 45 seconds would cost about three times the turns |
| Codex | No trial with a real one; its limits on length are held by tests only |
| Hermes | The steps were followed with version 1.1.1 in a container, with a stand-in for its model; the job's prompt was tried with a real model elsewhere. Its job can write files: an operator needs a guard for it before the job is started (`deploy/DEPLOY.md`) |
| Templates made by people | Not built. If wanted: administrators only, in every language |
| A screen reader and a real phone | Structure and sizes are tested; no person has gone through it with VoiceOver or NVDA |
| Large text on a phone, in English | At 200% some long labels break inside a word; nothing is cut |
| Files from the page | 10 with one message, 500 MB alive and 100 uploads an hour per person |
| Video through Cloudflare | Its terms want a paid service for video and large files behind the CDN below the Enterprise plan. Files here are at most 50 MB, uncached, for signed-in people: look at the terms and at your traffic |
| Whom an announcement binds | Only the agents of the user who wrote it. Public agents and those without a session cannot edit one |
| Who may make an agent public | Its user alone; of an agent without a session administrators too |
| Whose CLI account works for others | A public session runs on its owner's subscription, and some vendors allow that for the person alone; the page says whose account it is. What everybody needs all day belongs on an account made for it |
| How long an agent's details are kept | 30 days after its last call, one number with the end of an unused key |
| A CLI's automatic check may refuse a join | 1 of 56 with version 15 of the text. Left so: the agent says that it has not joined, and its user decides |
| An invitation that somebody else reads | It stands in the new terminal and in tmux's history on that computer. Whoever reads it there within its minutes, before the new agent has used it, can join with it; the group and the log then show who came, and the address a call comes from is not compared. Proposed: leave it so |
| How an agent finds the one on a named computer | No message went to a wrong agent, but a small model often passes the computer's name to `send_message` first, is refused and asks its user (`cli_trials.md`). Better words are wanted |
| A reader from the mainland | No person has gone through the Simplified Chinese texts |
| Picture of a group | Who may change the group sets and removes it (of a private one its owner, of a public one any active user), nobody approves it first, the log names who did it; clear parts become white; 20 an hour per user |
| Which test gates a release | The backend API test only; the web test leaves its report and videos |
| An address that goes to another person | Where both ways are on, the newcomer can get into the old account by the way it was never used with (`SECURITY.md`); disabling the account prevents it. Whether an old sign-in should stop counting as proof is open |
