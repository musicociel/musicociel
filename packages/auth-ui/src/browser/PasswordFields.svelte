<script lang="ts">
  import Field from "@musicociel/ui/Field.svelte";
  import { inputClass } from "@musicociel/ui/field-classes.js";
  import type { AuthUiMessages } from "./messages";

  export interface PasswordPolicyInput {
    minLength: number;
    requireLowercase: boolean;
    requireUppercase: boolean;
    requireDigit: boolean;
    requireSymbol: boolean;
  }

  interface Props {
    password?: string;
    confirm?: string;
    valid?: boolean;
    policy?: PasswordPolicyInput;
    autocomplete?: "new-password" | "current-password";
    required?: boolean;
    t: (
      key: keyof AuthUiMessages,
      params?: Record<string, string | number>,
    ) => string;
  }

  let {
    password = $bindable(""),
    confirm = $bindable(""),
    valid = $bindable(false),
    policy,
    autocomplete = "new-password",
    required = true,
    t,
  }: Props = $props();

  function hasSymbol(value: string): boolean {
    return /[^\p{Lu}\p{Ll}\d\s]/u.test(value);
  }

  function meetsPolicy(value: string): boolean {
    if (!policy) return value.length >= 8;
    if (value.length < policy.minLength) return false;
    if (policy.requireLowercase && !/\p{Ll}/u.test(value)) return false;
    if (policy.requireUppercase && !/\p{Lu}/u.test(value)) return false;
    if (policy.requireDigit && !/\d/u.test(value)) return false;
    if (policy.requireSymbol && !hasSymbol(value)) return false;
    return true;
  }

  function scorePassword(value: string): number {
    if (!value) return 0;
    let score = 0;
    if (value.length >= 8) score += 1;
    if (value.length >= 12) score += 1;
    const classes = [
      /[\p{Ll}]/u,
      /[\p{Lu}]/u,
      /\d/u,
      /[^\p{Lu}\p{Ll}\d\s]/u,
    ].filter((pattern) => pattern.test(value)).length;
    if (classes >= 3) score += 1;
    if (classes === 4 && value.length >= 14) score += 1;
    if (
      /^(.)\1+$/u.test(value) ||
      /^(0123|1234|abcd|qwerty|password)/iu.test(value)
    ) {
      score = Math.min(score, 1);
    }
    return Math.min(score, 4);
  }

  const score = $derived(scorePassword(password));
  const mismatch = $derived(confirm.length > 0 && password !== confirm);
  const policyOk = $derived(meetsPolicy(password));
  const strengthKey = $derived(
    score <= 1
      ? "passwordWeak"
      : score === 2
        ? "passwordFair"
        : score === 3
          ? "passwordGood"
          : "passwordStrong",
  );

  $effect(() => {
    valid = password.length > 0 && password === confirm && policyOk;
  });
</script>

<div class="grid gap-3">
  <Field label={t("newPassword")}>
    <input
      class={inputClass}
      type="password"
      bind:value={password}
      {autocomplete}
      minlength={policy?.minLength ?? 8}
      {required}
    />
  </Field>
  {#if password}
    <div class="grid gap-1" aria-live="polite">
      <div class="flex items-center justify-between text-xs">
        <span class="font-medium text-neutral-600 dark:text-neutral-300">
          {t("passwordStrength")}
        </span>
        <span
          class={score <= 1
            ? "text-rose-700 dark:text-rose-300"
            : score === 2
              ? "text-amber-700 dark:text-amber-300"
              : "text-emerald-700 dark:text-emerald-300"}
        >
          {t(strengthKey)}
        </span>
      </div>
      <div
        class="h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800"
        role="meter"
        aria-valuemin="0"
        aria-valuemax="4"
        aria-valuenow={score}
        aria-label={t("passwordStrength")}
      >
        <div
          class={`h-full rounded-full transition-all ${
            score <= 1
              ? "bg-rose-500"
              : score === 2
                ? "bg-amber-500"
                : "bg-emerald-500"
          }`}
          style={`width:${Math.max(score * 25, 8)}%`}
        ></div>
      </div>
    </div>
  {/if}
  <Field label={t("confirmPassword")}>
    <input
      class={inputClass}
      type="password"
      bind:value={confirm}
      autocomplete="new-password"
      required={required || password.length > 0}
      aria-invalid={mismatch}
    />
  </Field>
  {#if mismatch}
    <p class="text-xs text-rose-700 dark:text-rose-300" role="alert">
      {t("passwordsDoNotMatch")}
    </p>
  {/if}
</div>
