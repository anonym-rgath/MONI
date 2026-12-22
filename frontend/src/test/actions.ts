import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

// Opens "…" in the row of the entry.
export async function openActions(user: UserEvent, entry: string) {
  await user.click(await screen.findByRole('button', { name: `More actions for ${entry}` }))
}

// Chooses an action behind "…" in the row of the entry (ui/RowActions).
export async function chooseAction(user: UserEvent, action: string, entry: string) {
  await openActions(user, entry)
  await user.click(await screen.findByRole('button', { name: `${action} ${entry}` }))
}
