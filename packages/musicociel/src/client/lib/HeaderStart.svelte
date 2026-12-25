<script lang="ts">
  import BrandMark from "./BrandMark.svelte";
  import CurrentSessionButton from "./CurrentSessionButton.svelte";
  import HeaderSearchButton from "./HeaderSearchButton.svelte";

  interface Props {
    sessionPage?: boolean;
    following?: boolean;
    ended?: boolean;
    onSync?: () => void;
  }

  let {
    sessionPage = false,
    following = false,
    ended = false,
    onSync,
  }: Props = $props();
</script>

<div class="flex shrink-0 items-center gap-1">
  <BrandMark />
  <HeaderSearchButton />
  <CurrentSessionButton {sessionPage} {following} {ended} {onSync} />
</div>
