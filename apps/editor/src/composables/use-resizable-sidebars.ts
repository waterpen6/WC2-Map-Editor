import { computed, ref, watch } from "vue";

const LEFT_DEFAULT = 248;
const RIGHT_DEFAULT = 360;

export function useResizableSidebars() {
  const leftSidebarWidth = ref(readWidth("wc2-left-sidebar-width", LEFT_DEFAULT, 210, 420));
  const rightSidebarWidth = ref(readWidth("wc2-right-sidebar-width", RIGHT_DEFAULT, 300, 540));
  const workspaceStyle = computed(() => ({
    "--left-panel-width": `${leftSidebarWidth.value}px`,
    "--right-panel-width": `${rightSidebarWidth.value}px`
  }));

  watch(leftSidebarWidth, (width) => persistWidth("wc2-left-sidebar-width", width));
  watch(rightSidebarWidth, (width) => persistWidth("wc2-right-sidebar-width", width));

  return { leftSidebarWidth, rightSidebarWidth, workspaceStyle };
}

function readWidth(key: string, fallback: number, minimum: number, maximum: number): number {
  try {
    const value = Number.parseInt(localStorage.getItem(key) ?? "", 10);
    return Number.isFinite(value) ? Math.max(minimum, Math.min(maximum, value)) : fallback;
  } catch {
    return fallback;
  }
}

function persistWidth(key: string, width: number): void {
  try {
    localStorage.setItem(key, String(Math.round(width)));
  } catch {
    return;
  }
}
