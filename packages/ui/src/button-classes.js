export const buttonVariantClasses = {
  primary:
    "border border-brand-700 bg-brand-700 text-white shadow-sm hover:bg-brand-800 hover:border-brand-800",
  secondary:
    "border border-neutral-200 bg-white text-neutral-800 shadow-sm hover:border-brand-300 hover:bg-brand-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800",
  ghost:
    "border border-transparent bg-transparent text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-800",
  danger:
    "border border-rose-700 bg-rose-700 text-white shadow-sm hover:border-rose-800 hover:bg-rose-800",
};

export const buttonSizeClasses = {
  sm: "min-h-10 px-3 text-sm",
  md: "min-h-11 px-4 text-sm font-semibold",
};

/**
 * @param {keyof typeof buttonVariantClasses} variant
 * @param {keyof typeof buttonSizeClasses} size
 * @param {string} className
 */
export function buttonClass(variant = "primary", size = "md", className = "") {
  return `inline-flex min-w-10 items-center justify-center gap-2 rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-50 aria-pressed:shadow-inner aria-pressed:brightness-95 aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-brand-500 ${buttonVariantClasses[variant]} ${buttonSizeClasses[size]} ${className}`;
}
