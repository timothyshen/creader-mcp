import { afterEach, describe, expect, it } from "vitest"
import { isMain } from "../src/cli-main.js"

const argv1 = process.argv[1]
afterEach(() => { process.argv[1] = argv1! })

describe("isMain — a driver runs its CLI only when tsx launched that file", () => {
  it("is true for the launched file and false for an import", () => {
    process.argv[1] = new URL(import.meta.url).pathname
    expect(isMain(import.meta.url)).toBe(true)
    expect(isMain(new URL("../src/evolve.ts", import.meta.url).href)).toBe(false)
  })
})
