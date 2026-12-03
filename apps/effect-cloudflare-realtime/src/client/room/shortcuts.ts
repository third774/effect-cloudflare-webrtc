// The keyboard shortcuts of a call. The command key is Command on Apple
// platforms and Control on the others.
export type Shortcut = "ToggleMicrophone" | "ToggleCamera" | "ClosePanel"

export interface KeyPress {
  readonly key: string
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly repeat: boolean
  // True while an input method composes text. Its keys belong to it.
  readonly isComposing: boolean
}

export const isApplePlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform)

const commandKeys: Partial<Record<string, Shortcut>> = {
  d: "ToggleMicrophone",
  e: "ToggleCamera"
}

export const shortcutOf = (press: KeyPress, apple: boolean): Shortcut | null => {
  if (press.repeat || press.isComposing || press.altKey || press.shiftKey) return null
  const command = apple ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey
  if (command) return commandKeys[press.key.toLowerCase()] ?? null
  return press.key === "Escape" && !press.metaKey && !press.ctrlKey ? "ClosePanel" : null
}

export interface ShortcutKeys {
  // For a tooltip, for example "⌘D".
  readonly label: string
  // For the `aria-keyshortcuts` attribute, for example "Meta+D".
  readonly aria: string
}

export const commandShortcut = (letter: "D" | "E", apple: boolean): ShortcutKeys =>
  apple ? { label: `⌘${letter}`, aria: `Meta+${letter}` } : { label: `Ctrl+${letter}`, aria: `Control+${letter}` }
