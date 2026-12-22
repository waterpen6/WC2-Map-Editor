import { commonMessages } from "./messages/common";
import { editorMessages } from "./messages/editor";
import { errorMessages } from "./messages/errors";
import { statusMessages } from "./messages/status";

const catalog = {
  ...commonMessages,
  ...editorMessages,
  ...statusMessages,
  ...errorMessages
} as const;

export type Locale = "zh-CN" | "en-US";
export type MessageKey = keyof typeof catalog;
export type MessageParams = Record<string, string | number>;
export const MESSAGE_KEYS = Object.freeze(Object.keys(catalog) as MessageKey[]);

export interface MessageDescriptor {
  key: MessageKey;
  params?: MessageParams;
}

const localeIndexes: Record<Locale, 0 | 1> = { "zh-CN": 0, "en-US": 1 };
const listeners = new Set<(locale: Locale) => void>();
let activeLocale: Locale = "zh-CN";

export function isLocale(value: unknown): value is Locale {
  return value === "zh-CN" || value === "en-US";
}

export function getLocale(): Locale {
  return activeLocale;
}

export function setLocale(locale: Locale): void {
  if (locale === activeLocale) return;
  activeLocale = locale;
  for (const listener of listeners) listener(locale);
}

export function subscribeLocale(listener: (locale: Locale) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function t(key: MessageKey, params: MessageParams = {}): string {
  const template = catalog[key][localeIndexes[activeLocale]];
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    return value === undefined ? placeholder : String(value);
  });
}

export function message(key: MessageKey, params?: MessageParams): MessageDescriptor {
  return params ? { key, params } : { key };
}

export function resolveMessage(value: MessageDescriptor | string): string {
  return typeof value === "string" ? value : t(value.key, value.params);
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat(activeLocale).format(value);
}

export function formatDateTime(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(activeLocale, options).format(new Date(value));
}

export function validationMessage(code: string, params: MessageParams = {}): string {
  const key = `validation.${code}` as MessageKey;
  return key in catalog ? t(key, params) : code;
}
