import type { Config } from 'tailwindcss';

/**
 * Palette sampled from the Aervexel logo (`media/aervexel-logo-dark-small.png`):
 * deep blue #0F4C81 on a #0F1724 ground. `cyan` is remapped to the brand blue
 * so every accent in the UI (and the range inputs via `accent-cyan-400`)
 * inherits it without per-component overrides. `slate` is remapped to a
 * blue-biased neutral so panels and borders sit in the same family as the logo.
 */
const config: Config = {
  content: [
    './landing/**/*.{html,ts,tsx}',
    './dashboard/**/*.{html,ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        tunnel: {
          bg: '#0f1724',
          panel: '#0b1728',
          line: '#22374f',
          rim: '#4e9dda',
        },
        cyan: {
          50: '#edf5fc',
          100: '#d8eaf8',
          200: '#b3d5f0',
          300: '#85bce7',
          400: '#4e9dda',
          500: '#2e81c2',
          600: '#1e67a4',
          700: '#0f4c81',
          800: '#0c3d68',
          900: '#0a3054',
          950: '#061f37',
        },
        slate: {
          50: '#f4f7fc',
          100: '#e8eff8',
          200: '#cddbec',
          300: '#a9bed8',
          400: '#8199b7',
          500: '#637e9e',
          600: '#4c6684',
          700: '#3a5170',
          800: '#22374f',
          900: '#14263c',
          950: '#0b1728',
        },
      },
      fontFamily: {
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};

export default config;
