import { ref, watch } from "vue";
import type { MessageKey } from "@wc2/i18n";

export const SHORTCUT_CATEGORIES = [
  { id: "application", labelKey: "shortcut.category.application" },
  { id: "file", labelKey: "shortcut.category.file" },
  { id: "edit", labelKey: "shortcut.category.edit" },
  { id: "view", labelKey: "shortcut.category.view" },
  { id: "properties", labelKey: "shortcut.category.properties" },
  { id: "layer", labelKey: "shortcut.category.layer" },
  { id: "tool", labelKey: "shortcut.category.tool" },
  { id: "brush", labelKey: "shortcut.category.brush" },
  { id: "paint", labelKey: "shortcut.category.paint" },
  { id: "selection", labelKey: "shortcut.category.selection" },
  { id: "object", labelKey: "shortcut.category.object" }
] as const satisfies ReadonlyArray<{ id: string; labelKey: MessageKey }>;

export type ShortcutCategory = (typeof SHORTCUT_CATEGORIES)[number]["id"];

interface ShortcutDefinitionShape {
  id: string;
  category: ShortcutCategory;
  labelKey: MessageKey;
  defaultBinding: string | null;
  repeatable?: boolean;
}

export const SHORTCUT_DEFINITIONS = [
  { id: "application.home", category: "application", labelKey: "shortcut.command.returnHome", defaultBinding: null },
  { id: "application.recentProjects", category: "application", labelKey: "shortcut.command.openRecentProjects", defaultBinding: null },
  { id: "application.openShortcuts", category: "application", labelKey: "shortcut.command.openShortcutSettings", defaultBinding: "Mod+Comma" },
  { id: "application.openLogs", category: "application", labelKey: "shortcut.command.openLogs", defaultBinding: null },
  { id: "application.setExportDirectory", category: "application", labelKey: "shortcut.command.setExportDirectory", defaultBinding: null },
  { id: "application.toggleTheme", category: "application", labelKey: "shortcut.command.toggleTheme", defaultBinding: null },
  { id: "application.toggleLocale", category: "application", labelKey: "shortcut.command.toggleLocale", defaultBinding: null },
  { id: "file.newMap", category: "file", labelKey: "shortcut.command.newMap", defaultBinding: null },
  { id: "file.duplicateMap", category: "file", labelKey: "shortcut.command.duplicateMap", defaultBinding: null },
  { id: "file.open", category: "file", labelKey: "shortcut.command.openProject", defaultBinding: "Mod+KeyO" },
  { id: "file.save", category: "file", labelKey: "shortcut.command.saveProject", defaultBinding: "Mod+KeyS" },
  { id: "file.replaceMap", category: "file", labelKey: "shortcut.command.replaceMap", defaultBinding: null },
  { id: "file.exportMapResources", category: "file", labelKey: "shortcut.command.exportMapResources", defaultBinding: "Mod+Shift+KeyE" },
  { id: "file.exportPackage", category: "file", labelKey: "shortcut.command.exportPackage", defaultBinding: null },
  { id: "edit.undo", category: "edit", labelKey: "shortcut.command.undo", defaultBinding: "Mod+KeyZ" },
  { id: "edit.redo", category: "edit", labelKey: "shortcut.command.redo", defaultBinding: "Mod+Shift+KeyZ" },
  { id: "edit.duplicateObject", category: "edit", labelKey: "shortcut.command.duplicateObject", defaultBinding: "Mod+KeyD" },
  { id: "edit.deleteObject", category: "edit", labelKey: "shortcut.command.deleteObject", defaultBinding: "Delete" },
  { id: "view.fitMap", category: "view", labelKey: "shortcut.command.fitMap", defaultBinding: "KeyF" },
  { id: "view.toggleAreaIds", category: "view", labelKey: "shortcut.command.toggleAreaIds", defaultBinding: "KeyH" },
  { id: "view.toggleLeftPanel", category: "view", labelKey: "shortcut.command.toggleLeftPanel", defaultBinding: null },
  { id: "view.toggleRightPanel", category: "view", labelKey: "shortcut.command.toggleRightPanel", defaultBinding: null },
  { id: "properties.area", category: "properties", labelKey: "shortcut.command.showAreaProperties", defaultBinding: null },
  { id: "properties.effects", category: "properties", labelKey: "shortcut.command.showEffectsProperties", defaultBinding: null },
  { id: "properties.labels", category: "properties", labelKey: "shortcut.command.showLabelProperties", defaultBinding: null },
  { id: "properties.annotations", category: "properties", labelKey: "shortcut.command.showAnnotationProperties", defaultBinding: null },
  { id: "properties.topology", category: "properties", labelKey: "shortcut.command.showTopologyProperties", defaultBinding: null },
  { id: "properties.style", category: "properties", labelKey: "shortcut.command.showStyleProperties", defaultBinding: null },
  { id: "layer.toggleBackground", category: "layer", labelKey: "shortcut.command.toggleBackground", defaultBinding: null },
  { id: "layer.toggleTerrain", category: "layer", labelKey: "shortcut.command.toggleTerrain", defaultBinding: null },
  { id: "layer.toggleBorders", category: "layer", labelKey: "shortcut.command.toggleBorders", defaultBinding: null },
  { id: "layer.toggleAnnotations", category: "layer", labelKey: "shortcut.command.toggleAnnotations", defaultBinding: null },
  { id: "layer.toggleLabels", category: "layer", labelKey: "shortcut.command.toggleLabels", defaultBinding: null },
  { id: "layer.addPaint", category: "layer", labelKey: "shortcut.command.addPaintLayer", defaultBinding: null },
  { id: "layer.addLinework", category: "layer", labelKey: "shortcut.command.addLineworkLayer", defaultBinding: null },
  { id: "layer.importImage", category: "layer", labelKey: "shortcut.command.importImageLayer", defaultBinding: null },
  { id: "layer.freeTransform", category: "layer", labelKey: "layer.freeTransform", defaultBinding: "Mod+KeyT" },
  { id: "tool.crop", category: "tool", labelKey: "map.crop", defaultBinding: "KeyC" },
  { id: "layer.toggleActiveVisibility", category: "layer", labelKey: "shortcut.command.toggleActiveLayer", defaultBinding: null },
  { id: "layer.moveActiveUp", category: "layer", labelKey: "shortcut.command.moveActiveLayerUp", defaultBinding: null },
  { id: "layer.moveActiveDown", category: "layer", labelKey: "shortcut.command.moveActiveLayerDown", defaultBinding: null },
  { id: "layer.deleteActive", category: "layer", labelKey: "shortcut.command.deleteActiveLayer", defaultBinding: null },
  { id: "tool.select", category: "tool", labelKey: "shortcut.command.selectTool", defaultBinding: "KeyV" },
  { id: "tool.tax", category: "tool", labelKey: "shortcut.command.taxTool", defaultBinding: null },
  { id: "tool.brush", category: "tool", labelKey: "shortcut.command.brushTool", defaultBinding: "KeyB" },
  { id: "tool.paint", category: "tool", labelKey: "shortcut.command.paintTool", defaultBinding: null },
  { id: "tool.linework", category: "tool", labelKey: "shortcut.command.lineworkTool", defaultBinding: "KeyP" },
  { id: "tool.fill", category: "tool", labelKey: "shortcut.command.fillTool", defaultBinding: "KeyG" },
  { id: "tool.erase", category: "tool", labelKey: "shortcut.command.eraseTool", defaultBinding: "KeyE" },
  { id: "tool.label", category: "tool", labelKey: "shortcut.command.labelTool", defaultBinding: "KeyT" },
  { id: "tool.annotation", category: "tool", labelKey: "shortcut.command.annotationTool", defaultBinding: "KeyI" },
  { id: "tool.generateLinework", category: "tool", labelKey: "shortcut.command.generateLinework", defaultBinding: null },
  { id: "brush.decrease", category: "brush", labelKey: "shortcut.command.decreaseBrush", defaultBinding: "BracketLeft", repeatable: true },
  { id: "brush.increase", category: "brush", labelKey: "shortcut.command.increaseBrush", defaultBinding: "BracketRight", repeatable: true },
  { id: "brush.land", category: "brush", labelKey: "shortcut.command.brushLand", defaultBinding: null },
  { id: "brush.sea", category: "brush", labelKey: "shortcut.command.brushSea", defaultBinding: null },
  { id: "brush.circle", category: "brush", labelKey: "shortcut.command.brushCircle", defaultBinding: null },
  { id: "brush.square", category: "brush", labelKey: "shortcut.command.brushSquare", defaultBinding: null },
  { id: "brush.diamond", category: "brush", labelKey: "shortcut.command.brushDiamond", defaultBinding: null },
  { id: "brush.snapFree", category: "brush", labelKey: "shortcut.command.snapFree", defaultBinding: null },
  { id: "brush.snapMagnetic", category: "brush", labelKey: "shortcut.command.snapMagnetic", defaultBinding: null },
  { id: "brush.eraseBoundary", category: "brush", labelKey: "shortcut.command.eraseBoundary", defaultBinding: null },
  { id: "brush.eraseFree", category: "brush", labelKey: "shortcut.command.eraseFree", defaultBinding: null },
  { id: "brush.size16", category: "brush", labelKey: "shortcut.command.brushSize16", defaultBinding: null },
  { id: "brush.size32", category: "brush", labelKey: "shortcut.command.brushSize32", defaultBinding: null },
  { id: "brush.size64", category: "brush", labelKey: "shortcut.command.brushSize64", defaultBinding: null },
  { id: "brush.size128", category: "brush", labelKey: "shortcut.command.brushSize128", defaultBinding: null },
  { id: "brush.sizeMaximum", category: "brush", labelKey: "shortcut.command.brushSizeMaximum", defaultBinding: null },
  { id: "paint.openSettings", category: "paint", labelKey: "shortcut.command.openPaintSettings", defaultBinding: null },
  { id: "paint.toggleSettingsPin", category: "paint", labelKey: "shortcut.command.togglePaintSettingsPin", defaultBinding: null },
  { id: "paint.toggleMagnetic", category: "paint", labelKey: "shortcut.command.togglePaintMagnetic", defaultBinding: null },
  { id: "paint.modeNormal", category: "paint", labelKey: "shortcut.command.paintNormal", defaultBinding: null },
  { id: "paint.modeDissolve", category: "paint", labelKey: "shortcut.command.paintDissolve", defaultBinding: null },
  { id: "paint.modeAirbrush", category: "paint", labelKey: "shortcut.command.paintAirbrush", defaultBinding: null },
  { id: "paint.modeBlur", category: "paint", labelKey: "shortcut.command.paintBlur", defaultBinding: null },
  { id: "paint.modeSharpen", category: "paint", labelKey: "shortcut.command.paintSharpen", defaultBinding: null },
  { id: "paint.modeErase", category: "paint", labelKey: "shortcut.command.paintErase", defaultBinding: null },
  { id: "paint.boundaryBelow", category: "paint", labelKey: "shortcut.command.paintBoundaryBelow", defaultBinding: null },
  { id: "paint.boundaryAbove", category: "paint", labelKey: "shortcut.command.paintBoundaryAbove", defaultBinding: null },
  { id: "paint.falloffLinear", category: "paint", labelKey: "shortcut.command.paintFalloffLinear", defaultBinding: null },
  { id: "paint.falloffExponential", category: "paint", labelKey: "shortcut.command.paintFalloffExponential", defaultBinding: null },
  { id: "paint.falloffSoft", category: "paint", labelKey: "shortcut.command.paintFalloffSoft", defaultBinding: null },
  { id: "selection.clear", category: "selection", labelKey: "shortcut.command.clearSelection", defaultBinding: null },
  { id: "selection.expand", category: "selection", labelKey: "shortcut.command.expandSelection", defaultBinding: null },
  { id: "selection.shrink", category: "selection", labelKey: "shortcut.command.shrinkSelection", defaultBinding: null },
  { id: "selection.selectAll", category: "selection", labelKey: "shortcut.command.selectAllAreas", defaultBinding: "Mod+KeyA" },
  { id: "selection.invert", category: "selection", labelKey: "shortcut.command.invertAreaSelection", defaultBinding: null },
  { id: "selection.removeArea", category: "selection", labelKey: "shortcut.command.removeSelectedArea", defaultBinding: null },
  { id: "object.selectGroup", category: "object", labelKey: "shortcut.command.selectObjectGroup", defaultBinding: null },
  { id: "object.moveGroup", category: "object", labelKey: "shortcut.command.moveObjectGroup", defaultBinding: null },
  { id: "object.copyGroup", category: "object", labelKey: "shortcut.command.copyObjectGroup", defaultBinding: null },
  { id: "object.deleteGroup", category: "object", labelKey: "shortcut.command.deleteObjectGroup", defaultBinding: null },
  { id: "object.createLabelGroup", category: "object", labelKey: "shortcut.command.createLabelGroup", defaultBinding: null },
  { id: "object.expandLabels", category: "object", labelKey: "shortcut.command.expandAllLabels", defaultBinding: null },
  { id: "object.collapseLabels", category: "object", labelKey: "shortcut.command.collapseAllLabels", defaultBinding: null },
  { id: "object.importAnnotationAsset", category: "object", labelKey: "shortcut.command.importAnnotationAsset", defaultBinding: null },
  { id: "object.createAnnotationGroup", category: "object", labelKey: "shortcut.command.createAnnotationGroup", defaultBinding: null },
  { id: "object.expandAnnotations", category: "object", labelKey: "shortcut.command.expandAllAnnotations", defaultBinding: null },
  { id: "object.collapseAnnotations", category: "object", labelKey: "shortcut.command.collapseAllAnnotations", defaultBinding: null }
] as const satisfies readonly ShortcutDefinitionShape[];

export type ShortcutCommandId = (typeof SHORTCUT_DEFINITIONS)[number]["id"];
export type ShortcutDefinition = ShortcutDefinitionShape & { id: ShortcutCommandId };
export type ShortcutBindings = Record<ShortcutCommandId, string | null>;
export type ShortcutRestriction = "invalid" | "reserved";

export interface ShortcutAssignmentResult {
  ok: boolean;
  binding: string | null;
  conflictId?: ShortcutCommandId;
  restriction?: ShortcutRestriction;
}

const STORAGE_KEY = "wc2-map-editor.keyboard-shortcuts.v1";
export const SHORTCUT_COMMAND_EVENT = "wc2-map-editor:shortcut-command";
const MODIFIER_CODES = new Set([
  "AltLeft",
  "AltRight",
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
  "ShiftLeft",
  "ShiftRight"
]);
const RESERVED_BARE_CODES = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "CapsLock",
  "ContextMenu",
  "End",
  "Enter",
  "Escape",
  "F2",
  "Home",
  "NumLock",
  "NumpadEnter",
  "PageDown",
  "PageUp",
  "Pause",
  "PrintScreen",
  "ScrollLock",
  "Space",
  "Tab"
]);
const RESERVED_BINDINGS = new Set([
  "Alt+Escape",
  "Alt+F4",
  "Alt+Tab",
  "F5",
  "F11",
  "F12",
  "Shift+Escape",
  "Mod+Digit0",
  "Mod+Equal",
  "Mod+Minus",
  "Mod+KeyF",
  "Mod+KeyG",
  "Mod+KeyH",
  "Mod+KeyJ",
  "Mod+KeyL",
  "Mod+KeyN",
  "Mod+KeyP",
  "Mod+KeyQ",
  "Mod+KeyR",
  "Mod+KeyU",
  "Mod+KeyW",
  "Mod+Shift+Delete",
  "Mod+Shift+KeyI",
  "Mod+Shift+KeyN",
  "Mod+Shift+KeyO",
  "Mod+Shift+KeyR",
  "Mod+Shift+KeyT",
  "Mod+Shift+KeyW"
]);
const KEY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  Backquote: "`",
  Backslash: "\\",
  Backspace: "Backspace",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Delete: "Delete",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/"
});
const KEY_SEARCH_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  Backquote: ["backquote", "grave", "backtick"],
  Backslash: ["backslash"],
  Backspace: ["backspace", "back space"],
  BracketLeft: ["left bracket", "open bracket"],
  BracketRight: ["right bracket", "close bracket"],
  Comma: ["comma"],
  Delete: ["delete", "del"],
  Equal: ["plus", "equals"],
  Escape: ["escape", "esc"],
  Enter: ["enter", "return"],
  Minus: ["minus", "hyphen"],
  Period: ["period", "dot"],
  PageDown: ["page down", "pagedown"],
  PageUp: ["page up", "pageup"],
  Quote: ["quote", "apostrophe"],
  Semicolon: ["semicolon"],
  Slash: ["slash"],
  Space: ["space", "spacebar"],
  Tab: ["tab"],
  ArrowDown: ["arrow down", "down arrow", "down"],
  ArrowLeft: ["arrow left", "left arrow", "left"],
  ArrowRight: ["arrow right", "right arrow", "right"],
  ArrowUp: ["arrow up", "up arrow", "up"]
});
const definitionById = new Map<ShortcutCommandId, ShortcutDefinition>(
  SHORTCUT_DEFINITIONS.map((definition) => [definition.id, definition] as const)
);

function normalizeStoredBinding(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parts = value.split("+");
  const code = parts.pop();
  if (!code || !/^[A-Za-z][A-Za-z0-9]*$/.test(code) || MODIFIER_CODES.has(code)) return null;
  const modifiers = new Set(parts);
  if (modifiers.size !== parts.length || [...modifiers].some((part) => !["Mod", "Alt", "Shift"].includes(part))) return null;
  return [
    modifiers.has("Mod") ? "Mod" : null,
    modifiers.has("Alt") ? "Alt" : null,
    modifiers.has("Shift") ? "Shift" : null,
    code
  ].filter(Boolean).join("+");
}

export function shortcutRestriction(binding: string): ShortcutRestriction | null {
  const normalized = normalizeStoredBinding(binding);
  if (!normalized) return "invalid";
  const parts = normalized.split("+");
  const code = parts.at(-1)!;
  const hasModifier = parts.length > 1;
  if ((!hasModifier && RESERVED_BARE_CODES.has(code)) || RESERVED_BINDINGS.has(normalized)) return "reserved";
  return null;
}

function hasAltGraphModifier(event: KeyboardEvent): boolean {
  return typeof event.getModifierState === "function" && event.getModifierState("AltGraph");
}

export function shortcutFromKeyboardEvent(event: KeyboardEvent): string | null {
  const isMac = isMacPlatform();
  const modPressed = isMac ? event.metaKey : event.ctrlKey;
  if (
    event.isComposing
    || hasAltGraphModifier(event)
    || !event.code
    || MODIFIER_CODES.has(event.code)
    || (isMac ? event.ctrlKey : event.metaKey)
  ) return null;
  return [
    modPressed ? "Mod" : null,
    event.altKey ? "Alt" : null,
    event.shiftKey ? "Shift" : null,
    event.code
  ].filter(Boolean).join("+");
}

export function shortcutSearchQueryFromKeyboardEvent(event: KeyboardEvent): string | null {
  if (event.isComposing || hasAltGraphModifier(event) || !event.code) return null;
  const isMac = isMacPlatform();
  const modifierParts = [
    isMac ? (event.metaKey ? "Mod" : null) : (event.ctrlKey ? "Mod" : null),
    event.altKey ? "Alt" : null,
    event.shiftKey ? "Shift" : null
  ].filter((part): part is string => Boolean(part));

  if (MODIFIER_CODES.has(event.code)) {
    if (modifierParts.length) return formatShortcut(modifierParts.join("+"));
    if (event.code.startsWith("Control")) return "Ctrl";
    if (event.code.startsWith("Meta")) return "Cmd";
    if (event.code.startsWith("Alt")) return isMac ? "Option" : "Alt";
    if (event.code.startsWith("Shift")) return "Shift";
    return null;
  }

  const binding = [...modifierParts, event.code].join("+");
  return binding ? formatShortcut(binding) : null;
}

export function isShortcutModifierEvent(event: KeyboardEvent): boolean {
  return MODIFIER_CODES.has(event.code);
}

export function formatShortcut(binding: string | null): string {
  if (!binding) return "";
  const isMac = isMacPlatform();
  return binding.split("+").map((part) => {
    if (part === "Mod") return isMac ? "Cmd" : "Ctrl";
    if (part === "Alt") return isMac ? "Option" : "Alt";
    if (part === "Shift") return "Shift";
    if (part.startsWith("Key")) return part.slice(3);
    if (part.startsWith("Digit")) return part.slice(5);
    if (part.startsWith("Numpad")) return `Num ${part.slice(6)}`;
    return KEY_LABELS[part] ?? part.replace(/([a-z])([A-Z])/g, "$1 $2");
  }).join("+");
}

function shortcutPartSearchAliases(part: string): string[] {
  const spacedPart = part.replace(/([a-z])([A-Z])/g, "$1 $2");
  const aliases = new Set<string>([part, spacedPart]);
  const words = spacedPart.split(" ").filter(Boolean);
  if (words.length > 1) aliases.add([...words].reverse().join(" "));

  if (part === "Mod") {
    ["Mod", "Ctrl", "Control", "Cmd", "Command"].forEach((alias) => aliases.add(alias));
  } else if (part === "Alt") {
    ["Alt", "Option", "Opt"].forEach((alias) => aliases.add(alias));
  } else if (part === "Shift") {
    aliases.add("Shift");
  } else {
    const formatted = KEY_LABELS[part] ?? spacedPart;
    if (formatted) aliases.add(formatted);
    for (const alias of KEY_SEARCH_ALIASES[part] ?? []) aliases.add(alias);
    if (part.startsWith("Key")) {
      const key = part.slice(3);
      aliases.add(key);
      aliases.add(`Key ${key}`);
    } else if (part.startsWith("Digit")) {
      const digit = part.slice(5);
      aliases.add(digit);
      aliases.add(`Digit ${digit}`);
    } else if (part.startsWith("Numpad")) {
      const key = part.slice(6);
      aliases.add(`Num ${key}`);
      aliases.add(`Numpad ${key}`);
      aliases.add(key);
    }
  }
  return [...aliases].filter(Boolean);
}

function collectShortcutSearchVariants(
  aliases: readonly string[][],
  index: number,
  selected: string[],
  result: Set<string>
): void {
  if (index >= aliases.length) {
    for (const separator of ["+", " ", ""]) result.add(selected.join(separator));
    return;
  }
  for (const alias of aliases[index] ?? []) {
    selected.push(alias);
    collectShortcutSearchVariants(aliases, index + 1, selected, result);
    selected.pop();
  }
}

function shortcutSearchVariants(binding: string | null): string[] {
  if (!binding) return [];
  const parts = binding.split("+");
  const aliases = new Set<string>([
    binding,
    formatShortcut(binding),
    parts.join(" "),
    parts.join("")
  ]);
  collectShortcutSearchVariants(parts.map(shortcutPartSearchAliases), 0, [], aliases);
  return [...aliases];
}

export function shortcutSearchText(binding: string | null): string {
  return shortcutSearchVariants(binding).join(" ");
}

export function normalizeShortcutSearch(value: string): string {
  const normalizedValue = value.normalize("NFKC").trim();
  const punctuationAlias: Readonly<Record<string, string>> = {
    "+": "plus",
    "-": "minus",
    ".": "period",
    ",": "comma",
    "/": "slash"
  };
  if (normalizedValue.length === 1 && punctuationAlias[normalizedValue]) return punctuationAlias[normalizedValue];
  return normalizedValue
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLocaleLowerCase()
    .replace(/\b(control|ctrl|command|cmd|meta|win|windows)(?:\s+(left|right))?\b/g, "mod")
    .replace(/\b(alt|option|opt)(?:\s+(left|right))?\b/g, "alt")
    .replace(/\bshift(?:\s+(left|right))?\b/g, "shift")
    .replace(/\bkey\s+(?=[a-z0-9])/g, "")
    .replace(/\bdigit\s+(?=[0-9])/g, "")
    .replace(/\bnumpad\s*(?=[a-z0-9])/g, "num ")
    .replace(/[+_\-./,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function searchTokens(value: string): string[] {
  return normalizeShortcutSearch(value).split(" ").filter(Boolean);
}

function containsTokenSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  if (!needle.length || needle.length > haystack.length) return false;
  for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    if (needle.every((token, offset) => haystack[index + offset] === token)) return true;
  }
  return false;
}

export function shortcutSearchScore(binding: string | null, query: string): number {
  const needle = searchTokens(query);
  if (!needle.length || !binding) return 0;
  const normalizedNeedle = needle.join(" ");
  let best = 0;
  for (const alias of shortcutSearchVariants(binding)) {
    const aliasText = normalizeShortcutSearch(alias);
    if (!aliasText) continue;
    if (aliasText === normalizedNeedle) {
      best = Math.max(best, 100);
      continue;
    }
    const aliasTokens = aliasText.split(" ").filter(Boolean);
    if (containsTokenSequence(aliasTokens, needle)) best = Math.max(best, 80);
    else if (needle.every((token) => aliasTokens.includes(token))) best = Math.max(best, 65);
    else if (needle.every((token) => token.length > 1 && aliasTokens.some((aliasToken) => aliasToken.startsWith(token)))) best = Math.max(best, 40);
  }
  return best;
}

export function shortcutMatchesSearch(binding: string | null, query: string): boolean {
  if (!searchTokens(query).length) return true;
  return shortcutSearchScore(binding, query) > 0;
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
}

export function shortcutDefinition(id: ShortcutCommandId): ShortcutDefinition {
  return definitionById.get(id)!;
}

export function dispatchShortcutCommand(id: ShortcutCommandId): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ShortcutCommandId>(SHORTCUT_COMMAND_EVENT, { detail: id }));
}

export function shortcutConflict(
  id: ShortcutCommandId,
  binding: string,
  bindings: ShortcutBindings = shortcutBindings.value
): ShortcutCommandId | null {
  const normalized = normalizeStoredBinding(binding);
  if (!normalized) return null;
  for (const definition of SHORTCUT_DEFINITIONS) {
    if (definition.id !== id && bindings[definition.id] === normalized) return definition.id;
  }
  return null;
}

function defaultBindings(): ShortcutBindings {
  return Object.fromEntries(
    SHORTCUT_DEFINITIONS.map((definition) => [definition.id, definition.defaultBinding])
  ) as ShortcutBindings;
}

function loadBindings(): ShortcutBindings {
  const defaults = defaultBindings();
  if (typeof localStorage === "undefined") return defaults;
  let stored: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed as Record<string, unknown>;
  } catch {
    stored = null;
  }
  if (!stored) return defaults;

  const result = {} as ShortcutBindings;
  const used = new Set<string>();
  
  for (const definition of SHORTCUT_DEFINITIONS) {
    const hasStored = Object.prototype.hasOwnProperty.call(stored, definition.id);
    if (!hasStored) continue;
    const saved = stored[definition.id];
    if (saved === null) {
      result[definition.id] = null;
      continue;
    }
    const binding = normalizeStoredBinding(saved);
    if (!binding || shortcutRestriction(binding) !== null || used.has(binding)) continue;
    result[definition.id] = binding;
    used.add(binding);
  }
  for (const definition of SHORTCUT_DEFINITIONS) {
    if (Object.prototype.hasOwnProperty.call(result, definition.id)) continue;
    const binding = definition.defaultBinding
      && shortcutRestriction(definition.defaultBinding) === null
      && !used.has(definition.defaultBinding)
      ? definition.defaultBinding
      : null;
    result[definition.id] = binding;
    if (binding) used.add(binding);
  }
  return result;
}

export const shortcutBindings = ref<ShortcutBindings>(loadBindings());

watch(shortcutBindings, (value) => {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    
  }
}, { deep: true });

export function assignShortcut(id: ShortcutCommandId, binding: string | null): ShortcutAssignmentResult {
  if (binding === null) {
    shortcutBindings.value = { ...shortcutBindings.value, [id]: null };
    return { ok: true, binding: null };
  }
  const normalized = normalizeStoredBinding(binding);
  if (!normalized) return { ok: false, binding: null, restriction: "invalid" };
  const restriction = shortcutRestriction(normalized);
  if (restriction) return { ok: false, binding: normalized, restriction };
  const conflictId = shortcutConflict(id, normalized);
  if (conflictId) return { ok: false, binding: normalized, conflictId };
  shortcutBindings.value = { ...shortcutBindings.value, [id]: normalized };
  return { ok: true, binding: normalized };
}

export function resetShortcut(id: ShortcutCommandId): ShortcutAssignmentResult {
  return assignShortcut(id, shortcutDefinition(id).defaultBinding);
}

export function resetAllShortcuts(): void {
  shortcutBindings.value = defaultBindings();
}
