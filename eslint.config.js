// @ts-check
// Flat ESLint config shared by every workspace.
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'data/', 'reports/', 'coverage/', 'infra/', 'apps/web/dist/'] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    files: ['apps/api/**/*.js'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['apps/web/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
