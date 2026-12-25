export interface PaginateItem {
  width: number;
  height: number;
}

export interface PaginateOptions {
  width: number;
  height: number;
  xMargin?: number;
  yMargin?: number;
  bottomMargin?: number;
  xSpace?: number;
  ySpace?: number;
}

export interface PlacedItem {
  page: number;
  left: number;
  top: number;
  scale: number;
  width: number;
  height: number;
}

export interface Pagination {
  pageCount: number;
  items: PlacedItem[];
  minScale: number;
}

interface Column {
  items: PlacedItem[];
  width: number;
  height: number;
}

interface Page {
  columns: Column[];
}

function scaledItem(
  item: PaginateItem,
  width: number,
  height: number,
): PlacedItem {
  const itemWidth = Number.isFinite(item.width) ? Math.max(0, item.width) : 0;
  const itemHeight = Number.isFinite(item.height)
    ? Math.max(0, item.height)
    : 0;
  const scale = Math.min(
    1,
    itemWidth ? width / itemWidth : 1,
    itemHeight ? height / itemHeight : 1,
  );
  return {
    page: 0,
    left: 0,
    top: 0,
    scale,
    width: itemWidth * scale,
    height: itemHeight * scale,
  };
}

export function paginate(
  items: readonly PaginateItem[],
  options: PaginateOptions,
): Pagination {
  const {
    width,
    height,
    xMargin = 10,
    yMargin = 10,
    bottomMargin = yMargin,
    xSpace = 20,
    ySpace = 0,
  } = options;
  const usableWidth = Math.max(0, width - 2 * xMargin);
  const usableHeight = Math.max(0, height - yMargin - bottomMargin);
  const layoutTolerance = 0.5;
  if (!items.length) return { pageCount: 1, items: [], minScale: 1 };

  const placedItems = items.map((item) =>
    scaledItem(item, usableWidth, usableHeight),
  );
  const pages: Page[] = [{ columns: [] }];
  let page = pages[0]!;
  let column: Column = { items: [], width: 0, height: 0 };
  let usedWidth = 0;
  page.columns.push(column);
  let minScale = 1;

  for (const item of placedItems) {
    minScale = Math.min(minScale, item.scale);
    if (
      column.items.length > 0 &&
      column.height + ySpace + item.height > usableHeight + layoutTolerance
    ) {
      column = { items: [], width: 0, height: 0 };
      if (usedWidth + xSpace + item.width > usableWidth + layoutTolerance) {
        page = { columns: [] };
        pages.push(page);
        usedWidth = 0;
      } else {
        usedWidth += xSpace;
      }
      page.columns.push(column);
    } else if (
      column.items.length > 0 &&
      page.columns.length > 1 &&
      usedWidth + item.width - column.width > usableWidth + layoutTolerance
    ) {
      const previousPage = page;
      previousPage.columns.pop();
      usedWidth -= xSpace + column.width;
      page = { columns: [column] };
      pages.push(page);
      usedWidth = column.width;
    }

    if (item.width > column.width) {
      usedWidth += item.width - column.width;
      column.width = item.width;
    }
    if (column.items.length > 0) column.height += ySpace;
    column.items.push(item);
    column.height += item.height;
  }

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const currentPage = pages[pageIndex]!;
    let left = xMargin;
    for (const currentColumn of currentPage.columns) {
      let top = yMargin;
      for (const item of currentColumn.items) {
        item.page = pageIndex;
        item.left = left;
        item.top = top;
        top += item.height + ySpace;
      }
      left += currentColumn.width + xSpace;
    }
  }

  return { pageCount: pages.length, items: placedItems, minScale };
}
