/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          950: 'rgb(var(--color-bg) / <alpha-value>)',
          900: 'rgb(var(--color-surface) / <alpha-value>)',
          850: 'rgb(var(--color-secondary) / <alpha-value>)',
          800: 'rgb(var(--color-elevated) / <alpha-value>)',
          700: 'rgb(var(--color-subtle) / <alpha-value>)'
        },
        brand: {
          DEFAULT: 'rgb(var(--color-accent) / <alpha-value>)'
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif']
      },
      keyframes: {
        pulseDot: {
          '0%, 100%': { opacity: '1', transform: 'scale(1)' },
          '50%': { opacity: '0.5', transform: 'scale(1.25)' }
        },
        slideIn: {
          '0%': { opacity: '0', transform: 'translateY(-6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' }
        }
      },
      animation: {
        'pulse-dot': 'pulseDot 1.8s ease-in-out infinite',
        'slide-in': 'slideIn 0.25s ease-out'
      }
    }
  },
  plugins: []
};
