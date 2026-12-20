import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'design/**', 'docs/**', 'packages/web/public/**', 'packages/desktop/app/**', 'packages/desktop/release/**', 'packages/android/app/build/**', 'packages/android/app/src/main/assets/app/generated/**', 'packages/node/test/fakeOpencode.mjs'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: ['./packages/*/tsconfig.json', './tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Plan 3.7: no catch that discards an error, and no promise left unobserved.
      'no-empty': ['error', { allowEmptyCatch: false }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  { files: ['eslint.config.js'], ...tseslint.configs.disableTypeChecked },
  // The desktop app's own page script and build script are plain JavaScript, outside any tsconfig.
  {
    files: ['packages/desktop/scripts/**/*.mjs', 'packages/desktop/static/**/*.js'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: { window: 'readonly', document: 'readonly', location: 'readonly', URLSearchParams: 'readonly', process: 'readonly', console: 'readonly' } },
  },
  { files: ['packages/android/scripts/**/*.mjs'], ...tseslint.configs.disableTypeChecked, languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: { process: 'readonly', console: 'readonly' } } },
  // The Android app's own screens: classic scripts sharing phone.js, which the app's line to its code (WarshaPhone) serves.
  {
    files: ['packages/android/app/src/main/assets/**/*.js'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      sourceType: 'script',
      globals: {
        window: 'readonly', document: 'readonly', location: 'readonly', navigator: 'readonly', sessionStorage: 'readonly', addEventListener: 'readonly', setTimeout: 'readonly',
        Event: 'readonly', HTMLInputElement: 'readonly', BarcodeDetector: 'readonly', WarshaPhone: 'readonly',
        say: 'readonly', sayAll: 'readonly', ask: 'readonly', go: 'readonly', showError: 'readonly',
      },
    },
  },
  { files: ['packages/android/app/src/main/assets/app/phone.js'], rules: { '@typescript-eslint/no-unused-vars': 'off', 'no-redeclare': 'off' } },
);
