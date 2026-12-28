/** A group's icon and picture in English: what the dialogs say, what a refusal says, and the log. */
import { API, dialog, expect, main, openInfo, test } from '../app.ts'
import { cutter, cutting, quarters } from '../pictures.ts'

// See `group-picture.spec.ts`.
test.use({ trace: 'off' })

test('a picture is chosen, refused in plain words, cut, saved, and named in the log', async ({ page, narrow, mock }) => {
  await page.goto(`/g/${API}`)
  const pane = await openInfo(page, narrow, 'View group details and members')
  await pane.getByRole('button', { name: 'Change icon' }).click()
  // A file chooser takes longer than the dialog needs to fade in; the test does not.
  await expect(dialog(page).getByRole('heading', { name: 'Change icon' })).toBeFocused()
  await dialog(page).locator('input[type=file]').setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') })
  await expect(dialog(page).getByRole('alert')).toHaveText('This picture cannot be used. Choose a JPEG, PNG or WebP image.')
  await cutting(page, quarters())
  await expect(cutter(page).getByRole('application', { name: 'Picture area' })).toBeFocused()
  await page.keyboard.press('+')
  await expect(cutter(page).getByRole('status')).toHaveText('Zoom 115%, showing the middle of the picture')
  await mock.set({ picturesLeft: 0 })
  await cutter(page).getByRole('button', { name: 'Save' }).click()
  await expect(cutter(page).getByRole('alert')).toHaveText('Too many attempts. Wait 30 minutes and try again.')
  await mock.set({ picturesLeft: 5 })
  await cutter(page).getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Picture changed')).toBeVisible()
  await pane.getByRole('button', { name: 'Change icon' }).click()
  await expect(dialog(page).getByRole('radio', { name: 'Uploaded picture' })).toBeChecked()
  await page.goto('/log?action=group_picture_set')
  await expect(main(page).getByRole('listitem')).toHaveText([/lin uploaded a picture for “API v2 遷移”/])
})

for (const [width, height] of [[320, 568], [390, 844]] as const)
  test(`large text, ${width} x ${height}: no word on a button is cut in two`, async ({ page }) => {
    const cut = () =>
      dialog(page).locator('.btn:visible').evaluateAll((buttons) =>
        buttons.flatMap((button) => {
          const range = document.createRange()
          const texts = [...button.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE)
          return texts.flatMap((text) =>
            [...text.textContent!.matchAll(/\S+/g)].filter(({ 0: word, index }) => {
              range.setStart(text, index)
              range.setEnd(text, index + word.length)
              return range.getClientRects().length > 1
            }).map(([word]) => word),
          )
        }),
      )
    await page.setViewportSize({ width, height })
    for (const [path, opener, last] of [['/chats', 'Create a group', 'Create'], [`/g/${API}/info`, 'Change icon', 'Save']] as const) {
      await page.goto(path)
      await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
      await page.getByRole('button', { name: opener }).click()
      if (path === '/chats') await dialog(page).getByRole('button', { name: 'Choose an icon' }).click()
      await expect(dialog(page).locator('.btn:visible')).toHaveText([...(path === '/chats' ? ['Choose an icon'] : []), 'Upload picture', last, 'Cancel'])
      expect(await cut()).toEqual([])
    }
  })
