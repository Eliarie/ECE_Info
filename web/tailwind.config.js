/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Existing link, focus and selected-state utilities share the site palette.
        accent: Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900]
          .map((shade) => [shade, `rgb(var(--accent-${shade}) / <alpha-value>)`])),
        gray: {
          50: 'var(--site-background)',
          200: 'var(--site-line)',
          400: '#737373',
          500: 'var(--site-muted)',
          600: '#5a5a5a',
          700: '#484848',
          800: '#353535',
          900: 'var(--site-ink)',
        },
      },
    },
  },
  plugins: [],
}
