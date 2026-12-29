// Template of one major item of doc/e2e_test_plan.md, section 6.
//
// Copy to NN_<slug>.mjs (NN = the major item's number) and write its sub-items as real assertions on what the hub and
// the page answer. run_e2e.mjs finds every scripts/tests/NN_*.mjs; a file that starts with an underscore is skipped.
// Every sub-item needs its entry "#### N.M ..." in the plan, in the same change: the runner refuses to start otherwise.
//
// Contract (export default):
//   id         two digits, the same as the file name's
//   name       the major item's title, for report.md
//   video      NN_<slug>.mp4, the same as the file name
//   look       DESKTOP (default) or PHONE
//   exclusive  true: runs alone, after the others (it changes what every user sees, or stops a service)
//   last       true, with exclusive: after the other ones that run alone
//   setup()    once, before the recording: users, groups, agents. Throwing fails the whole major item
//   teardown() after it, also after a failure: s.end(), and whatever of this item would stay in everybody's to-do
//   tests[]    in order, on ONE page, in ONE recording: { id: "N.M", name, timeout?, allowProblems?, async fn(page, context) }
//              - throw (expect, assert, equal) to fail
//              - start by making its own precondition true (signInAs, a fresh page load): an earlier sub-item may have failed
//              - a page error, a console error or a request to another host fails it, unless allowProblems is set
//
// Agents are scripted MCP clients (lib/agent.mjs): s.agent("claude" | "codex" | "antigravity" | "other"), s.member(),
// s.standing(). A group is private: s.group(ana, "Name", { people: [ben] }) invites, { open: true } makes it public, and an
// agent joins only where its user is. join() passes the connect code of that user's page by itself. Nothing is mocked. Other people act
// through their own web API session (user.web), which is another browser as far as the hub can tell.
"use strict";

import { equal, expect, main, scenario, signInAs } from "../lib/harness.mjs";

const s = scenario("NN"); // names of this item carry "NN" and the run's token
let ana;
let group;
let agent;

export default {
  id: "NN",
  name: "<title of the major item>",
  video: "NN_<slug>.mp4",

  async setup() {
    ana = await s.user("ana"); // approved beforehand, signed in
    group = await s.group(ana, "A group");
    agent = await s.member(ana, group, "Helper", "claude"); // joined, approved by its user's tap on the right code
    await agent.drain();
  },
  teardown: () => s.end(),

  tests: [
    {
      id: "N.1",
      name: "<what is done and what must be true afterwards>",
      async fn(page) {
        await signInAs(page, ana, `/g/${group.id}`);
        // Drive the page as a person would ...
        await expect(main(page).getByRole("heading", { level: 2, name: group.name })).toBeVisible();
        // ... and hold it against the other side: what the agent got, what the API reports.
        equal((await ana.web.get(`/groups/${group.id}`)).members.map((member) => member.id), [agent.id], "members of the group");
      },
    },
  ],
};
