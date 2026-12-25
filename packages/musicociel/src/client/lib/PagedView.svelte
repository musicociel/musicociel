<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { ChevronLeft, ChevronRight } from "@lucide/svelte";
  import { paginate, type Pagination } from "@musicociel/paginate";
  import * as m from "./paraglide/messages.js";
  import IconButton from "./ui/IconButton.svelte";

  interface Props {
    page?: number;
    onPageCount?: (pageCount: number) => void;
    onPageChange?: (page: number, detail: { byUser: boolean }) => void;
    onVerticalSwipe?: (direction: -1 | 1) => void;
    showPager?: boolean;
    itemPages?: number[];
    onItemScales?: (scales: number[]) => void;
    children: Snippet;
    class?: string;
    style?: string;
  }

  let {
    page = $bindable(0),
    onPageCount,
    onPageChange,
    onVerticalSwipe,
    showPager = true,
    itemPages = $bindable([]),
    onItemScales,
    children,
    class: className = "",
    style = "",
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let itemsContainer: HTMLDivElement | undefined = $state();
  let pagerElement: HTMLDivElement | undefined = $state();
  let pageCount = $state(1);
  let dragging = $state(false);
  let transitioning = $state(false);
  let measuring = $state(false);
  let measured = $state(false);
  let layout: Pagination | undefined;
  let elements: HTMLElement[] = [];
  let reportedPageCount: number | undefined;
  let reportedItemScales: number[] | undefined;
  let measurementFrame = 0;
  let measurementReleaseFrame = 0;
  let transformFrame = 0;
  let transitionTimer = 0;
  let lastObservedPage = page;
  let userPageChange: number | undefined;
  let dragOffset = 0;
  let pointer:
    | {
        id: number;
        x: number;
        y: number;
        axis: "horizontal" | "vertical" | undefined;
      }
    | undefined;
  let clickSuppressed = false;
  let clickSuppressionTimer = 0;

  function suppressNextClick() {
    clickSuppressed = true;
    window.clearTimeout(clickSuppressionTimer);
    clickSuppressionTimer = window.setTimeout(() => {
      clickSuppressed = false;
      clickSuppressionTimer = 0;
    }, 250);
  }

  function clearClickSuppression() {
    clickSuppressed = false;
    window.clearTimeout(clickSuppressionTimer);
    clickSuppressionTimer = 0;
  }

  function handleClickCapture(event: MouseEvent) {
    if (!clickSuppressed) return;
    clearClickSuppression();
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function scheduleMeasure() {
    if (measurementFrame) return;
    window.cancelAnimationFrame(measurementReleaseFrame);
    measurementReleaseFrame = 0;
    measuring = true;
    measurementFrame = requestAnimationFrame(() => {
      measure();
      if (!measurementFrame) {
        measurementReleaseFrame = requestAnimationFrame(() => {
          measurementReleaseFrame = 0;
          measuring = false;
        });
      }
    });
  }

  function scheduleTransforms() {
    if (transformFrame) return;
    transformFrame = requestAnimationFrame(() => {
      transformFrame = 0;
      applyTransforms();
    });
  }

  function applyTransforms() {
    if (!container || !layout) return;
    const width = container.clientWidth;
    for (const [index, element] of elements.entries()) {
      const placement = layout.items[index];
      if (!placement) continue;
      element.dataset.pageIndex = String(placement.page);
      const left =
        (placement.page - page) * width + placement.left + dragOffset;
      element.style.transform = `translate(${left}px, ${placement.top}px) scale(${placement.scale})`;
    }
  }

  function applyInert() {
    if (!layout || dragging || transitioning) return;
    for (const [index, element] of elements.entries()) {
      const hidden = layout.items[index]?.page !== page;
      element.inert = hidden;
      if (hidden) element.setAttribute("aria-hidden", "true");
      else element.removeAttribute("aria-hidden");
    }
  }

  function startTransition() {
    transitioning = true;
    window.clearTimeout(transitionTimer);
    transitionTimer = window.setTimeout(
      () => {
        transitioning = false;
        applyInert();
      },
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 170,
    );
  }

  function measure() {
    measurementFrame = 0;
    if (!container || !itemsContainer) return;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return;
    const anchorItemIndex =
      layout?.items.findIndex((item) => item.page === page) ?? -1;

    elements = Array.from(
      itemsContainer.querySelectorAll<HTMLElement>("[data-page-item]"),
    );
    const style = window.getComputedStyle(container);
    const readOption = (name: string, fallback: number) => {
      const value = Number.parseFloat(style.getPropertyValue(name));
      return Number.isFinite(value) ? value : fallback;
    };
    const xMargin = readOption("--page-x-margin", 8);
    const yMargin = readOption("--page-y-margin", 8);
    const xSpace = readOption("--page-x-space", 40);
    const ySpace = readOption("--page-y-space", 24);
    const itemMaxWidth = Math.max(0, width - 2 * xMargin);
    for (const element of elements) {
      element.style.width = "max-content";
      element.style.maxWidth = `${itemMaxWidth}px`;
    }

    const itemSizes = elements.map((element) => ({
      width: Math.max(element.offsetWidth, element.scrollWidth),
      height: Math.max(element.offsetHeight, element.scrollHeight),
    }));
    const options = { width, height, xMargin, yMargin, xSpace, ySpace };
    const initialLayout = paginate(itemSizes, options);
    if (showPager && initialLayout.pageCount > 1 && !pagerElement) {
      pageCount = initialLayout.pageCount;
      measured = false;
      scheduleMeasure();
      return;
    }
    layout =
      initialLayout.pageCount > 1 && pagerElement
        ? paginate(itemSizes, {
            ...options,
            bottomMargin: yMargin + pagerElement.offsetHeight,
          })
        : initialLayout;
    itemPages = layout.items.map((item) => item.page);
    const itemScales = layout.items.map((item) => item.scale);
    if (
      !reportedItemScales ||
      reportedItemScales.length !== itemScales.length ||
      reportedItemScales.some((scale, index) => scale !== itemScales[index])
    ) {
      reportedItemScales = itemScales;
      onItemScales?.(itemScales);
    }
    if (layout.pageCount !== pageCount) {
      pageCount = layout.pageCount;
    }
    if (reportedPageCount !== pageCount) {
      reportedPageCount = pageCount;
      onPageCount?.(pageCount);
    }
    const anchorPage =
      anchorItemIndex >= 0 ? layout.items[anchorItemIndex]?.page : undefined;
    const boundedPage = Math.max(
      0,
      Math.min(pageCount - 1, anchorPage ?? page),
    );
    if (boundedPage !== page) {
      userPageChange = undefined;
      page = boundedPage;
    }
    applyTransforms();
    measured = true;
    applyInert();
  }

  function setPage(nextPage: number, byUser: boolean) {
    if (nextPage < 0 || nextPage >= pageCount || nextPage === page) return;
    userPageChange = byUser ? nextPage : undefined;
    page = nextPage;
  }

  function handlePointerDown(event: PointerEvent) {
    clearClickSuppression();
    if (
      (event.pointerType !== "touch" && event.pointerType !== "pen") ||
      event.button !== 0 ||
      (event.target instanceof Element &&
        event.target.closest("button,a,input,select,textarea"))
    )
      return;
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      axis: undefined,
    };
  }

  function handlePointerMove(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    if (event.pointerType === "mouse" && (event.buttons & 1) === 0) {
      pointer = undefined;
      dragOffset = 0;
      dragging = false;
      applyInert();
      scheduleTransforms();
      return;
    }
    const deltaX = event.clientX - pointer.x;
    const deltaY = event.clientY - pointer.y;
    if (!pointer.axis) {
      const movedX = Math.abs(deltaX);
      const movedY = Math.abs(deltaY);
      if (Math.max(movedX, movedY) <= 10) return;
      if (movedX > movedY) {
        pointer.axis = "horizontal";
        suppressNextClick();
        dragging = true;
        transitioning = false;
        window.clearTimeout(transitionTimer);
        container?.setPointerCapture(event.pointerId);
      } else {
        pointer.axis = "vertical";
        suppressNextClick();
        if (onVerticalSwipe) {
          container?.setPointerCapture(event.pointerId);
          event.preventDefault();
        }
      }
    }
    if (pointer.axis === "horizontal") {
      dragOffset = deltaX;
      scheduleTransforms();
    } else if (onVerticalSwipe) {
      event.preventDefault();
    }
  }

  function finishPointer(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const axis = pointer.axis;
    const deltaX = event.clientX - pointer.x;
    const deltaY = event.clientY - pointer.y;
    pointer = undefined;
    if (!axis) return;

    if (axis === "vertical") {
      if (Math.abs(deltaY) > 40) {
        event.preventDefault();
        onVerticalSwipe?.(deltaY < 0 ? 1 : -1);
      }
      return;
    }

    dragging = false;
    dragOffset = 0;
    const nextPage =
      Math.abs(deltaX) > 40 && Math.abs(deltaX) > Math.abs(deltaY)
        ? page + (deltaX < 0 ? 1 : -1)
        : page;
    event.preventDefault();
    if (nextPage === page) startTransition();
    setPage(nextPage, true);
    scheduleTransforms();
  }

  function cancelPointer(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const axis = pointer.axis;
    pointer = undefined;
    if (axis !== "horizontal") return;
    dragging = false;
    dragOffset = 0;
    startTransition();
    scheduleTransforms();
  }

  $effect(() => {
    const currentPage = page;
    if (currentPage === lastObservedPage) return;
    const byUser = userPageChange === currentPage;
    userPageChange = undefined;
    lastObservedPage = currentPage;
    onPageChange?.(currentPage, { byUser });
    startTransition();
    scheduleTransforms();
  });

  onMount(() => {
    const root = container;
    const items = itemsContainer;
    if (!root || !items) return;
    const containerObserver = new window.ResizeObserver(scheduleMeasure);
    const itemObserver = new window.ResizeObserver(scheduleMeasure);
    const mutationObserver = new window.MutationObserver(() => {
      itemObserver.disconnect();
      elements = Array.from(
        items.querySelectorAll<HTMLElement>("[data-page-item]"),
      );
      for (const element of elements) itemObserver.observe(element);
      scheduleMeasure();
    });
    containerObserver.observe(root);
    mutationObserver.observe(items, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    elements = Array.from(
      items.querySelectorAll<HTMLElement>("[data-page-item]"),
    );
    for (const element of elements) itemObserver.observe(element);
    scheduleMeasure();
    root.addEventListener("click", handleClickCapture, true);

    return () => {
      containerObserver.disconnect();
      itemObserver.disconnect();
      mutationObserver.disconnect();
      root.removeEventListener("click", handleClickCapture, true);
      window.cancelAnimationFrame(measurementFrame);
      window.cancelAnimationFrame(measurementReleaseFrame);
      window.cancelAnimationFrame(transformFrame);
      window.clearTimeout(transitionTimer);
      window.clearTimeout(clickSuppressionTimer);
    };
  });
</script>

<div
  bind:this={container}
  role="group"
  class={`paged-view relative h-full w-full overflow-hidden ${measured ? "" : "paged-view-initial"} ${measuring ? "paged-view-measuring" : ""} ${dragging ? "paged-view-dragging" : ""} ${onVerticalSwipe ? "paged-view-vertical-swipe" : ""} ${className}`}
  {style}
  data-page-count={pageCount}
  data-current-page={page}
  onpointerdown={handlePointerDown}
  onpointermove={handlePointerMove}
  onpointerup={finishPointer}
  onpointercancel={cancelPointer}
>
  <div bind:this={itemsContainer} class="absolute inset-0">
    {@render children()}
  </div>
  {#if showPager && pageCount > 1}
    <div
      bind:this={pagerElement}
      class="paged-view-pager absolute bottom-2 right-2 z-10 flex items-center gap-0.5 rounded-full border border-neutral-300 bg-white/95 px-0.5 py-0.5 text-xs text-neutral-700 shadow-md dark:border-neutral-700 dark:bg-neutral-900/95 dark:text-neutral-200"
      role="group"
      aria-label={`${page + 1} / ${pageCount}`}
    >
      <IconButton
        icon={ChevronLeft}
        label={m.previousPage()}
        class="h-6 min-h-6 w-6 min-w-6"
        disabled={page <= 0}
        onclick={() => setPage(page - 1, true)}
      />
      <span class="min-w-7 text-center tabular-nums" aria-live="polite">
        {page + 1}/{pageCount}
      </span>
      <IconButton
        icon={ChevronRight}
        label={m.nextPage()}
        class="h-6 min-h-6 w-6 min-w-6"
        disabled={page >= pageCount - 1}
        onclick={() => setPage(page + 1, true)}
      />
    </div>
  {/if}
</div>

<style>
  .paged-view {
    touch-action: pan-y pinch-zoom;
  }

  .paged-view-vertical-swipe {
    touch-action: pinch-zoom;
  }

  .paged-view :global([data-page-item]) {
    position: absolute;
    top: 0;
    left: 0;
    transform-origin: top left;
    transition: transform 150ms ease;
  }

  .paged-view-initial :global([data-page-item]),
  .paged-view-measuring :global([data-page-item]),
  .paged-view-dragging :global([data-page-item]) {
    transition: none;
  }

  .paged-view-initial :global([data-page-item]) {
    visibility: hidden;
  }

  @media (prefers-reduced-motion: reduce) {
    .paged-view :global([data-page-item]) {
      transition: none;
    }
  }
</style>
