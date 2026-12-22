import { onBeforeUnmount, onMounted } from "vue";
import {
  SHORTCUT_COMMAND_EVENT,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";

type ShortcutCommandHandlers = Partial<Record<ShortcutCommandId, () => unknown>>;

export function useShortcutCommands(handlers: ShortcutCommandHandlers): void {
  const onCommand = (event: Event): void => {
    const id = (event as CustomEvent<ShortcutCommandId>).detail;
    const handler = handlers[id];
    if (handler) void handler();
  };

  onMounted(() => window.addEventListener(SHORTCUT_COMMAND_EVENT, onCommand));
  onBeforeUnmount(() => window.removeEventListener(SHORTCUT_COMMAND_EVENT, onCommand));
}
