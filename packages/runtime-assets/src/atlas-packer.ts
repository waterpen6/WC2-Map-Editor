export interface PackItem {
  id: number;
  width: number;
  height: number;
  renderScale?: number;
  refx?: number;
  refy?: number;
}

export interface Placement extends PackItem {
  x: number;
  y: number;
}

export interface PackedPage {
  placements: Placement[];
}

interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PageState extends PackedPage {
  free: Rectangle[];
}

export function packRectangles(items: readonly PackItem[], size = 1024, maxPages = 2, padding = 1): PackedPage[] {
  const pages: PageState[] = [];
  const sorted = [...items].sort((left, right) => {
    const dimension = Math.max(right.width, right.height) - Math.max(left.width, left.height);
    return dimension || right.width * right.height - left.width * left.height || left.id - right.id;
  });
  for (const item of sorted) {
    if (item.width + padding * 2 > size || item.height + padding * 2 > size) {
      throw new Error(t("error.atlasBounds", { id: item.id, width: item.width, height: item.height, size }));
    }
    let target = findPlacement(pages, item, padding);
    if (!target && pages.length < maxPages) {
      pages.push({ placements: [], free: [{ x: 0, y: 0, width: size, height: size }] });
      target = findPlacement(pages, item, padding);
    }
    if (!target) throw new Error(t("error.atlasPacking", { id: item.id, pages: maxPages, size }));
    const used = {
      x: target.rect.x,
      y: target.rect.y,
      width: item.width + padding * 2,
      height: item.height + padding * 2
    };
    target.page.placements.push({ ...item, x: used.x + padding, y: used.y + padding });
    target.page.free = prune(splitFreeRectangles(target.page.free, used));
  }
  return pages.map(({ placements }) => ({ placements }));
}

function findPlacement(pages: PageState[], item: PackItem, padding: number): { page: PageState; rect: Rectangle } | null {
  const width = item.width + padding * 2;
  const height = item.height + padding * 2;
  let best: { page: PageState; rect: Rectangle; score: number } | null = null;
  for (const page of pages) {
    for (const rect of page.free) {
      if (width > rect.width || height > rect.height) continue;
      const score = Math.min(rect.width - width, rect.height - height) * 1_000_000 + rect.width * rect.height - width * height;
      if (!best || score < best.score) best = { page, rect, score };
    }
  }
  return best;
}

function splitFreeRectangles(freeRectangles: Rectangle[], used: Rectangle): Rectangle[] {
  const next: Rectangle[] = [];
  for (const free of freeRectangles) {
    if (!intersects(free, used)) {
      next.push(free);
      continue;
    }
    if (used.x > free.x) next.push({ x: free.x, y: free.y, width: used.x - free.x, height: free.height });
    if (used.x + used.width < free.x + free.width) {
      next.push({ x: used.x + used.width, y: free.y, width: free.x + free.width - used.x - used.width, height: free.height });
    }
    if (used.y > free.y) next.push({ x: free.x, y: free.y, width: free.width, height: used.y - free.y });
    if (used.y + used.height < free.y + free.height) {
      next.push({ x: free.x, y: used.y + used.height, width: free.width, height: free.y + free.height - used.y - used.height });
    }
  }
  return next.filter((rect) => rect.width > 0 && rect.height > 0);
}

function prune(rectangles: Rectangle[]): Rectangle[] {
  return rectangles.filter((candidate, index) => !rectangles.some((other, otherIndex) => index !== otherIndex && contains(other, candidate)));
}

function intersects(left: Rectangle, right: Rectangle): boolean {
  return left.x < right.x + right.width && left.x + left.width > right.x && left.y < right.y + right.height && left.y + left.height > right.y;
}

function contains(outer: Rectangle, inner: Rectangle): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}
import { t } from "@wc2/i18n";
