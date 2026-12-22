import { MAX_MAP_OBJECT_NAME_LENGTH } from "@wc2/domain";
import { t } from "@wc2/i18n";

export function readObjectNumber(event: Event): number | null {
  const input = event.target as HTMLInputElement;
  input.setCustomValidity("");
  const value = input.valueAsNumber;
  if (!Number.isFinite(value) && input.validity.valid) {
    input.setCustomValidity(t("error.objectNumberInvalid"));
  }
  return input.reportValidity() && Number.isFinite(value) ? value : null;
}

export function readObjectName(event: Event): string | null {
  const input = event.target as HTMLInputElement;
  const value = input.value;
  input.setCustomValidity(value.trim() && Array.from(value).length <= MAX_MAP_OBJECT_NAME_LENGTH
    ? ""
    : t("validation.annotation-name", { count: MAX_MAP_OBJECT_NAME_LENGTH }));
  return input.reportValidity() ? value : null;
}
