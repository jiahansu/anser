import { toastController } from '@ionic/vue'

/** Short confirmation of something the user just did. Errors stay next to their control instead. */
export async function toast(message: string): Promise<void> {
  const element = await toastController.create({ message, duration: 4000, position: 'top', cssClass: 'notice' })
  await element.present()
}
