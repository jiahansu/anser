// Forms of questions on the page (doc/architecture.md section 4, "Questions to a person"), for major items 04, 17 and 18.
// By role and structure only, so in any language; every wording is quoted where it is asserted.
//
//   clean(agent, user)              before a form is asked: nothing of that agent waits, nothing is left in its inbox
//   cardOf(page, text)              the card of the question with that heading (or question) in the open conversation
//   choice(card, name), words(card), button(card, name)     a choice, the field, a button of the step on the screen
//   begins(card, at, question)      a step begins: number and question, with the focus, at the upper edge
//   rows(scope), unfolded(card)     questions with their answers, line by line: review, own message, behind the disclosure
//   placed(locator)                 where it lies in the window of its conversation
//   answersTo(agent, id)            the `answer` message of that question
"use strict";

import { assert, equal, eventually, expect, main } from "./harness.mjs";

/** The note beside the answers of a form (`forms.NOTE` of the backend). */
export const NOTE = "From the person you asked, signed in. Closed: no resolve_question. `own_words` adds to what was picked; without `picked` it is the whole answer. `skipped`: left out, assume nothing.";

/** An agent may have five questions open, and a sub-item that failed leaves its own behind. */
export async function clean(agent, user) {
  for (const one of (await user.web.get("/todo")).questions) if (one.agent.id === agent.id) await agent.tool("resolve_question", { question_id: one.id, withdrawn: true });
  await agent.drain();
}

/** The message that carries the question, not the answer that quotes it. */
export const asking = (page, text) => main(page).locator("article").filter({ has: page.locator(".question"), hasText: text });
export const cardOf = (page, text) => asking(page, text).locator(".question");

export const choice = (card, name) => card.getByRole("radio", { name, exact: true }).or(card.getByRole("checkbox", { name, exact: true }));
export const words = (card) => card.getByRole("textbox");
/** A button that rests after a step is `aria-disabled`: a click or a tap waits for it by itself. */
export const button = (card, name) => card.getByRole("button", { name, exact: true });

/** The kinds of choices a step offers, in order: `role` is radio or checkbox. */
export async function offers(card, role, names) {
  await expect(card.getByRole(role)).toHaveCount(names.length);
  equal((await card.locator("label").filter({ has: card.page().getByRole(role) }).allInnerTexts()).map((text) => text.trim().split("\n")[0]), names, "the choices");
}

/** In px from the edges of the pane that scrolls: `top` from its upper edge, `below` beyond its lower one. */
export const placed = (locator) =>
  locator.evaluate((element) => {
    const pane = element.closest(".pane-body");
    const [own, edge] = [element.getBoundingClientRect(), pane.getBoundingClientRect()];
    return { top: own.top - edge.top, below: own.bottom - edge.bottom, height: own.height, room: pane.clientHeight, scrolled: pane.scrollTop, toEnd: pane.scrollHeight - pane.scrollTop - pane.clientHeight };
  });

/** `edge: false`: where nothing below the card gives room to bring the question up. */
export async function begins(card, at, question, { edge = true } = {}) {
  const head = card.locator("legend");
  await expect(head).toContainText(at);
  await expect(head).toContainText(question);
  await expect(head).toBeFocused();
  if (!edge) return;
  await eventually(
    async () => {
      const { top } = await placed(head);
      assert(top >= -1 && top <= 40, `${at} begins ${Math.round(top)} px from the upper edge of the conversation`);
    },
    { timeout: 2000 },
  );
}

/** One list of lines per question. Only of what is on the screen: a closed disclosure has no lines. */
export const rows = async (scope) => (await scope.getByRole("listitem").allInnerTexts()).map((text) => text.split("\n").map((line) => line.trim()).filter(Boolean));

export async function unfolded(card) {
  if (!(await card.locator("details").evaluate((one) => one.open))) await card.locator("summary").click();
  await expect(card.getByRole("listitem").first()).toBeVisible();
  return rows(card);
}

export const answersTo = (agent, id) => agent.receive((message) => message.kind === "answer" && message.question_id === id, { what: "the answers" });
