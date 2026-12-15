import type { Config } from 'tailwindcss';

/**
 * Aervexel Dashboard & UI Design System:
 * Deep viewport #05070B, panel #0A0F18, surfaces #101724 / #162033,
 * crisp #F1F5F9 primary ink, #94A3B8 secondary labels, #64748B muted text,
 * #2563EB / #3B82F6 cobalt accent, #10B981 settled, #F59E0B warn, #EF4444 danger,
 * and IBM Plex Sans / Chivo Mono typography.
 */
const config: Config = {
  content: [
    './landing/**/*.{html,ts,tsx}',
    './dashboard/**/*.{html,ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        viewport: '#05070B',
        panel: '#0A0F18',
        surface: {
          DEFAULT: '#101724',
          solid: '#101724',
          elevated: '#162033',
          control: '#101724',
          hover: '#162033',
        },
        line: {
          subtle: '#1B2538',
          DEFAULT: '#26344D',
          strong: '#3B4F73',
        },
        ink: {
          primary: '#F1F5F9',
          secondary: '#94A3B8',
          muted: '#64748B',
        },
        accent: {
          cobalt: '#2563EB',
          'cobalt-hi': '#3B82F6',
        },
        status: {
          settled: '#10B981',
          warn: '#F59E0B',
          danger: '#EF4444',
        },
      },
      fontFamily: {
        display: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Display"',
          '"SF Pro Text"',
          '"Inter"',
          'system-ui',
          'sans-serif',
        ],
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Text"',
          '"SF Pro Display"',
          '"Inter"',
          'system-ui',
          'sans-serif',
        ],
        mono: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Text"',
          '"Inter"',
          'system-ui',
          'sans-serif',
        ],
      },
    },
  },
  plugins: [],
};

export default config;
