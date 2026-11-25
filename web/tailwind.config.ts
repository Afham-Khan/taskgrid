import type { Config } from "tailwindcss";

const role = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: ["selector", '[data-theme="night"]'],
  theme: {
    extend: {
      colors: {
        bg: role("bg"),
        surface: role("surface"),
        panel: role("panel"),
        elevated: role("elevated"),
        border: { DEFAULT: role("border"), strong: role("border-strong") },
        fg: { DEFAULT: role("fg"), 2: role("fg-2") },
        muted: role("muted"),
        subtle: role("subtle"),
        primary: { DEFAULT: role("primary"), fg: role("primary-fg"), hover: role("primary-hover") },
        brand: { DEFAULT: role("brand"), fg: role("brand-fg"), text: role("brand-text"), soft: role("brand-soft") },
        focus: role("focus"),
        "on-solid": role("on-solid"),
        scrim: role("scrim"),
        state: {
          idle: role("state-idle"),
          busy: role("state-busy"),
          suspect: role("state-suspect"),
          dead: role("state-dead"),
          frozen: role("state-frozen"),
          stolen: role("state-stolen"),
          completed: role("state-completed"),
        },
        "state-text": {
          idle: role("state-idle-text"),
          busy: role("state-busy-text"),
          suspect: role("state-suspect-text"),
          dead: role("state-dead-text"),
          frozen: role("state-frozen-text"),
          stolen: role("state-stolen-text"),
          completed: role("state-completed-text"),
        },
        policy: {
          rr: role("policy-rr"),
          ll: role("policy-ll"),
          ws: role("policy-ws"),
        },
      },
      fontFamily: {
        sans: ["var(--font-geist-sans)", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        mono: ["var(--font-geist-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem" }],
      },
      borderRadius: {
        DEFAULT: "6px",
        md: "8px",
        lg: "10px",
        xl: "14px",
      },
      boxShadow: {
        card: "0 1px 0 rgb(var(--shadow) / 0.04), 0 1px 2px rgb(var(--shadow) / 0.05)",
        pop: "0 8px 24px -6px rgb(var(--shadow) / 0.18), 0 2px 6px rgb(var(--shadow) / 0.08)",
        sheet: "0 24px 64px -12px rgb(var(--shadow) / 0.35)",
      },
      transitionTimingFunction: {
        out: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
      keyframes: {
        enter: {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        fade: { from: { opacity: "0" }, to: { opacity: "1" } },
        "sheet-in": { from: { transform: "translateX(24px)", opacity: "0" }, to: { transform: "translateX(0)", opacity: "1" } },
        pulse: { "0%, 100%": { opacity: "1" }, "50%": { opacity: "0.35" } },
      },
      animation: {
        enter: "enter 320ms cubic-bezier(0.22, 1, 0.36, 1) both",
        fade: "fade 200ms ease-out both",
        "sheet-in": "sheet-in 260ms cubic-bezier(0.22, 1, 0.36, 1) both",
        pulse: "pulse 1.6s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};

export default config;
