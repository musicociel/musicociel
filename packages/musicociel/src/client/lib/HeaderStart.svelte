<script lang="ts">
  import { ArrowLeft } from "@lucide/svelte";
  import BrandMark from "./BrandMark.svelte";
  import CurrentSessionButton from "./CurrentSessionButton.svelte";
  import HeaderSearchButton from "./HeaderSearchButton.svelte";
  import * as m from "./paraglide/messages.js";
  import IconLink from "@musicociel/ui/IconLink.svelte";
  import { navigationClick } from "@musicociel/ui/navigation-click.js";

  interface Props {
    sessionPage?: boolean;
    following?: boolean;
    ended?: boolean;
    onSync?: () => void;
    onBack?: () => void;
    backHref?: string;
  }

  let {
    sessionPage = false,
    following = false,
    ended = false,
    onSync,
    onBack,
    backHref,
  }: Props = $props();
</script>

<div class="flex shrink-0 items-center gap-1">
  {#if onBack && backHref}
    <IconLink
      icon={ArrowLeft}
      label={m.back()}
      href={backHref}
      class="h-9 min-h-9 w-9 min-w-9 sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10"
      onclick={(event) => navigationClick(event, onBack)}
    />
  {/if}
  <BrandMark class={onBack ? "max-[399px]:hidden" : ""} />
  <HeaderSearchButton />
  <CurrentSessionButton {sessionPage} {following} {ended} {onSync} />
</div>
