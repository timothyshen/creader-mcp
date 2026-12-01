/**
 * @input  CreaderRest + the seeded book id.
 * @output loadCharacter(): the protagonist as the prompt builders want it (card, [hidden], [told],
 *         prohibitions) plus the raw rows, in one round trip pair.
 * @pos    persona-cli — the server reloads the character after every stage change through this.
 */
import { characterFromCreader, type CharacterRow, type NoteRow } from "./character-from-creader.js"
import type { CreaderRest } from "./creader-rest.js"

export async function loadCharacter(api: CreaderRest, bookId: string) {
  const characters = await api.call<CharacterRow[]>("GET", `/api/books/${bookId}/characters`)
  const notes = await api.call<NoteRow[]>("GET", `/api/books/${bookId}/notes`)
  return { character: characterFromCreader(characters, notes), characters, notes }
}
