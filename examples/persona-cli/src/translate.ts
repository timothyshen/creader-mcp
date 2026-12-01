/**
 * @input  An AI SDK model (cheap; default deepseek-chat in serve.ts).
 * @output translatorWith(model): English → spoken Simplified Chinese, or null on any failure. The gates
 *         only ever read the English; the translation is a caption, never the record.
 * @pos    persona-cli — the server's second language. The character speaks English; the screen shows both.
 */
import { generateText, type LanguageModel } from "ai"

const SYSTEM = `Translate what this man says into natural spoken Simplified Chinese, the way a bilingual friend would relay it across a table. Keep names, brands and place names as they are. Keep it as short as the original. Output only the translation — no notes, no quotation marks.`

export function translatorWith(model: LanguageModel): (text: string) => Promise<string | null> {
  return async (text) => {
    try {
      const r = await generateText({ model, system: SYSTEM, prompt: text })
      return r.text.trim() || null
    } catch (e) {
      console.error(`  translate failed: ${(e as Error).message.slice(0, 120)}`)
      return null
    }
  }
}
