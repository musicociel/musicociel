<script lang="ts">
  import { asset } from "$app/paths";
  import { onMount } from "svelte";
  import {
    ExternalLink,
    GitCommitHorizontal,
    Globe,
    LibraryBig,
    ListMusic,
    MonitorPlay,
    Scale,
  } from "@lucide/svelte";
  import * as m from "#lib/paraglide/messages.js";
  import { loadUiConfig } from "#lib/api";
  import type { UiConfig } from "../../../protocol/ui-config.js";
  import {
    commitUrl,
    experimentalBuild,
    hostedAppUrl,
    isHostedAppUrl,
    licenseName,
    licenseUrl,
    musicocielCommit,
    musicocielShortCommit,
    musicocielVersion,
    sourceRepositoryUrl,
  } from "#lib/build-info";

  let deployment = $state<UiConfig["deployment"]>();
  const usesHostedStaticApp =
    typeof window !== "undefined" && isHostedAppUrl(window.location.href);

  onMount(() => {
    let active = true;
    void loadUiConfig().then((config) => {
      if (active) deployment = config.deployment;
    });
    return () => {
      active = false;
    };
  });
</script>

<!-- Fixed project links are external and intentionally outside the hash router. -->
<!-- eslint-disable svelte/no-navigation-without-resolve -->

<svelte:head>
  <title>{m.aboutMusicociel()} · {m.appName()}</title>
</svelte:head>

<div class="mx-auto grid w-full max-w-4xl gap-4 px-3 py-4 sm:px-4 md:py-6">
  <section
    class="overflow-hidden rounded-2xl border border-brand-200 bg-white shadow-sm dark:border-brand-900 dark:bg-neutral-900"
    aria-labelledby="about-heading"
  >
    <div
      class="bg-gradient-to-br from-brand-700 via-brand-800 to-indigo-950 p-5 text-white sm:p-7"
    >
      <div class="flex items-start gap-4">
        <div
          class="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-white/40"
        >
          <img
            class="h-full w-full object-contain"
            src={asset("favicon.svg")}
            alt=""
          />
        </div>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h2 id="about-heading" class="text-xl font-semibold tracking-tight">
              {m.aboutMusicociel()}
            </h2>
            <span
              class="rounded-full bg-white/12 px-2.5 py-0.5 text-xs font-semibold ring-1 ring-white/20"
            >
              {musicocielVersion}
            </span>
            {#if experimentalBuild}
              <span
                class="rounded-full bg-amber-300 px-2.5 py-0.5 text-xs font-semibold text-amber-950"
              >
                {m.experimental()}
              </span>
            {/if}
          </div>
          <p class="mt-2 max-w-3xl text-sm font-medium text-brand-50">
            {m.aboutTagline()}
          </p>
        </div>
      </div>
      <p class="mt-5 max-w-3xl text-sm leading-6 text-brand-50/90">
        {m.aboutDescription()}
      </p>
    </div>
  </section>

  <section class="grid gap-3 sm:grid-cols-3" aria-label={m.aboutMusicociel()}>
    <article
      class="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div
        class="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-200"
      >
        <LibraryBig size={20} aria-hidden="true" />
      </div>
      <p class="text-sm leading-6 text-neutral-700 dark:text-neutral-200">
        {m.aboutFeatureLibraries()}
      </p>
    </article>
    <article
      class="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div
        class="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-200"
      >
        <ListMusic size={20} aria-hidden="true" />
      </div>
      <p class="text-sm leading-6 text-neutral-700 dark:text-neutral-200">
        {m.aboutFeatureRehearsal()}
      </p>
    </article>
    <article
      class="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
    >
      <div
        class="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-200"
      >
        <MonitorPlay size={20} aria-hidden="true" />
      </div>
      <p class="text-sm leading-6 text-neutral-700 dark:text-neutral-200">
        {m.aboutFeatureProjection()}
      </p>
    </article>
  </section>

  <section
    class="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
    aria-labelledby="hosting-heading"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 id="hosting-heading" class="text-base font-semibold">
        {m.hostingOptions()}
      </h3>
      <span
        class="inline-flex min-h-6 min-w-20 items-center justify-center rounded-full bg-brand-100 px-2.5 py-0.5 text-xs font-semibold text-brand-900 dark:bg-brand-950 dark:text-brand-100"
      >
        {#if deployment === "static"}
          {m.hostingModeStatic()}
        {:else if deployment === "server"}
          {m.hostingModeServer()}
        {/if}
      </span>
    </div>
    <div class="mt-3 grid gap-3 sm:grid-cols-2">
      <div class="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-950/60">
        <h4 class="text-sm font-semibold">{m.staticHostingTitle()}</h4>
        <p
          class="mt-1 text-sm leading-6 text-neutral-600 dark:text-neutral-300"
        >
          {m.staticHostingDescription()}
        </p>
      </div>
      <div class="rounded-lg bg-neutral-50 p-3 dark:bg-neutral-950/60">
        <h4 class="text-sm font-semibold">{m.serverHostingTitle()}</h4>
        <p
          class="mt-1 text-sm leading-6 text-neutral-600 dark:text-neutral-300"
        >
          {m.serverHostingDescription()}
        </p>
      </div>
    </div>
    <p
      class="mt-3 min-h-6 text-sm font-medium text-neutral-800 dark:text-neutral-100"
    >
      {#if deployment === "static"}
        {usesHostedStaticApp
          ? m.currentPublicStaticHost()
          : m.currentStaticHost()}
      {:else if deployment === "server"}
        {m.currentServerHost()}
      {/if}
    </p>
    {#if !usesHostedStaticApp}
      <div
        class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-neutral-200 pt-3 dark:border-neutral-800"
      >
        <a
          class="inline-flex items-center gap-1.5 rounded-full bg-brand-700 px-3 py-1.5 text-sm font-semibold !text-white transition-colors hover:bg-brand-800 dark:bg-brand-600 dark:hover:bg-brand-500"
          href={hostedAppUrl}
          target="_blank"
          rel="noreferrer"
        >
          <Globe size={15} aria-hidden="true" />
          {m.openHostedApp()}
          <ExternalLink size={13} aria-hidden="true" />
        </a>
        <span class="text-xs text-neutral-500 dark:text-neutral-400">
          {m.hostedAppDescription()}
        </span>
      </div>
    {/if}
  </section>

  <section
    class="rounded-xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
    aria-label={m.metadata()}
  >
    <dl class="divide-y divide-neutral-200 dark:divide-neutral-800">
      <div class="flex items-center justify-between gap-4 px-4 py-3">
        <dt class="text-sm font-medium text-neutral-600 dark:text-neutral-300">
          {m.version()}
        </dt>
        <dd class="text-sm font-semibold">{musicocielVersion}</dd>
      </div>
      {#if musicocielCommit}
        <div class="flex items-center justify-between gap-4 px-4 py-3">
          <dt
            class="flex items-center gap-1.5 text-sm font-medium text-neutral-600 dark:text-neutral-300"
          >
            <GitCommitHorizontal size={16} aria-hidden="true" />
            {m.commit()}
          </dt>
          <dd>
            <a
              class="inline-flex items-center gap-1 font-mono text-sm font-semibold text-brand-800 hover:underline dark:text-brand-200"
              href={commitUrl}
              target="_blank"
              rel="noreferrer"
            >
              {musicocielShortCommit}
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          </dd>
        </div>
      {/if}
      <div class="flex items-center justify-between gap-4 px-4 py-3">
        <dt
          class="flex items-center gap-1.5 text-sm font-medium text-neutral-600 dark:text-neutral-300"
        >
          <Scale size={16} aria-hidden="true" />
          {m.license()}
        </dt>
        <dd>
          <a
            class="inline-flex items-center gap-1 text-sm font-semibold text-brand-800 hover:underline dark:text-brand-200"
            href={licenseUrl}
            target="_blank"
            rel="noreferrer"
          >
            {licenseName}
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        </dd>
      </div>
      <div class="flex items-center justify-between gap-4 px-4 py-3">
        <dt class="text-sm font-medium text-neutral-600 dark:text-neutral-300">
          {m.sourceRepository()}
        </dt>
        <dd>
          <a
            class="inline-flex items-center gap-1 text-sm font-semibold text-brand-800 hover:underline dark:text-brand-200"
            href={sourceRepositoryUrl}
            target="_blank"
            rel="noreferrer"
          >
            {m.viewSourceRepository()}
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        </dd>
      </div>
    </dl>
  </section>
</div>
