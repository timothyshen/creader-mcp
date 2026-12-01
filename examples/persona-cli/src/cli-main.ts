/**
 * @input  A driver's import.meta.url and process.argv.
 * @output isMain(url): true when tsx launched that file, false when another module imported it —
 *         so a driver can export its work and keep its CLI entry; arg(name): `--name value`.
 * @pos    persona-cli — the seam that lets serve.ts call evolve / stories / stage without a child process.
 */
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

export function isMain(importMetaUrl: string): boolean {
  const argv1 = process.argv[1]
  if (!argv1) return false
  try { return resolve(argv1) === fileURLToPath(importMetaUrl) } catch { return false }
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
