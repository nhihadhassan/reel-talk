import coreWebVitals from 'eslint-config-next/core-web-vitals';
import typescript from 'eslint-config-next/typescript';

const config = [
  ...coreWebVitals,
  ...typescript,
  {
    ignores: ['.next/**', 'node_modules/**', 'drizzle/**', 'next-env.d.ts', 'test-results/**', 'playwright-report/**'],
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      // Poster/backdrop URLs are remote and already sized via next/image where it
      // matters; a handful of intentional <img>-free spots should not fail lint.
      '@next/next/no-img-element': 'error',
      'react/no-unescaped-entities': 'error',
      // New with Next 16's lint rules, and written for the React Compiler, which
      // is not used here. They object to working code in about thirty places.
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/refs': 'off',
    },
  },
];

export default config;
