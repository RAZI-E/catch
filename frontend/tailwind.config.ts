import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        canvas: "var(--canvas)",
        panel: "var(--panel)",
        sidebar: "var(--sidebar)",
        card: "var(--card)",
        "card-hover": "var(--card-hover)",
        recessed: "var(--recessed)",
        raised: "var(--raised)",
        hairline: "var(--hairline)",
        line: "var(--line)",
        hover: "var(--hover-fill)",
        danger: "var(--danger)",
        text: {
          DEFAULT: "var(--text)",
          primary: "var(--text-primary)",
          2: "var(--text-2)",
          secondary: "var(--text-secondary)",
          3: "var(--text-3)",
          tertiary: "var(--text-tertiary)",
          muted: "var(--text-muted)",
        },
        primary: {
          DEFAULT: "var(--primary)",
          hover: "var(--primary-hover)",
          soft: "var(--primary-soft)",
          strong: "var(--primary-strong)",
          16: "var(--primary-16)",
          subtle: "var(--primary-16)",
        },
        heat: {
          low: "var(--heat-low)",
          mid: "var(--heat-mid)",
          high: "var(--heat-high)",
        },
        background: "var(--canvas)",
        foreground: "var(--text-primary)",
        surface: {
          DEFAULT: "var(--sidebar)",
          muted: "var(--canvas)",
          elevated: "var(--raised)",
        },
        border: "var(--line)",
        muted: {
          DEFAULT: "var(--text-secondary)",
          foreground: "var(--text-tertiary)",
        },
      },
      boxShadow: {
        card: "var(--shadow-card)",
        "card-hover": "0 1px 3px rgba(23,26,33,0.10), 0 8px 24px rgba(23,26,33,0.08)",
      },
      fontSize: {
        "11": ["11px", { lineHeight: "14px" }],
        "12": ["12px", { lineHeight: "16px" }],
        "13": ["13px", { lineHeight: "18px" }],
        "15": ["15px", { lineHeight: "20px" }],
        "20": ["20px", { lineHeight: "26px" }],
      },
      borderRadius: {
        sm: "4px",
        DEFAULT: "6px",
        md: "6px",
        lg: "8px",
        xl: "12px",
        "2xl": "12px",
        full: "9999px",
      },
      fontFamily: {
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          '"SF Pro Text"',
          '"Inter Variable"',
          "var(--font-inter)",
          "system-ui",
          "sans-serif",
        ],
        serif: ['"Source Serif 4"', "var(--font-serif)", "Georgia", "serif"],
      },
    },
  },
  plugins: [],
};

export default config;
