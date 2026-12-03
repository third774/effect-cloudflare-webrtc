import { describe, expect, it } from "vitest"
import { commandShortcut, isApplePlatform, type KeyPress, shortcutOf } from "./shortcuts.ts"

const press = (key: string, modifiers: Partial<Omit<KeyPress, "key">> = {}): KeyPress => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...modifiers
})

describe("shortcutOf", () => {
  it("uses Command on Apple platforms", () => {
    expect(shortcutOf(press("d", { metaKey: true }), true)).toBe("ToggleMicrophone")
    expect(shortcutOf(press("e", { metaKey: true }), true)).toBe("ToggleCamera")
    expect(shortcutOf(press("d", { ctrlKey: true }), true)).toBe(null)
  })

  it("uses Control on other platforms", () => {
    expect(shortcutOf(press("d", { ctrlKey: true }), false)).toBe("ToggleMicrophone")
    expect(shortcutOf(press("e", { ctrlKey: true }), false)).toBe("ToggleCamera")
    expect(shortcutOf(press("d", { metaKey: true }), false)).toBe(null)
  })

  it("accepts an upper-case letter, for example with Caps Lock", () => {
    expect(shortcutOf(press("D", { metaKey: true }), true)).toBe("ToggleMicrophone")
  })

  it("ignores a letter with no command key, or with more modifiers", () => {
    expect(shortcutOf(press("d"), true)).toBe(null)
    expect(shortcutOf(press("d", { metaKey: true, shiftKey: true }), true)).toBe(null)
    expect(shortcutOf(press("d", { metaKey: true, altKey: true }), true)).toBe(null)
    expect(shortcutOf(press("d", { metaKey: true, ctrlKey: true }), true)).toBe(null)
  })

  it("ignores a key that repeats while it is held", () => {
    expect(shortcutOf(press("d", { metaKey: true, repeat: true }), true)).toBe(null)
  })

  it("closes the panel with Escape", () => {
    expect(shortcutOf(press("Escape"), true)).toBe("ClosePanel")
    expect(shortcutOf(press("Escape"), false)).toBe("ClosePanel")
    expect(shortcutOf(press("Escape", { metaKey: true }), true)).toBe(null)
  })

  it("leaves the keys of an input method to it", () => {
    expect(shortcutOf(press("Escape", { isComposing: true }), true)).toBe(null)
  })
})

describe("the platform", () => {
  it("is Apple for macOS and iOS", () => {
    expect(isApplePlatform("MacIntel")).toBe(true)
    expect(isApplePlatform("macOS")).toBe(true)
    expect(isApplePlatform("iPhone")).toBe(true)
    expect(isApplePlatform("Win32")).toBe(false)
    expect(isApplePlatform("Linux x86_64")).toBe(false)
  })

  it("gives the labels of each platform", () => {
    expect(commandShortcut("D", true)).toEqual({ label: "⌘D", aria: "Meta+D" })
    expect(commandShortcut("E", false)).toEqual({ label: "Ctrl+E", aria: "Control+E" })
  })
})
