import { readonly, ref } from "vue";
import {
  formatDateTime as formatSharedDateTime,
  formatNumber as formatSharedNumber,
  getLocale,
  subscribeLocale,
  t as translate,
  type MessageKey,
  type MessageParams
} from "@wc2/i18n";

const locale = ref(getLocale());
subscribeLocale((value) => {
  locale.value = value;
});

export function useI18n() {
  const t = (key: MessageKey, params?: MessageParams): string => {
    locale.value;
    return translate(key, params);
  };
  const number = (value: number): string => {
    locale.value;
    return formatSharedNumber(value);
  };
  const dateTime = (value: Date | string | number, options?: Intl.DateTimeFormatOptions): string => {
    locale.value;
    return formatSharedDateTime(value, options);
  };
  return { locale: readonly(locale), t, number, dateTime };
}
