import { defineConfig } from 'oxlint';

export default defineConfig({
  ignorePatterns: ['dist/**', 'release/**'],
  plugins: ['eslint', 'typescript', 'import'],
  jsPlugins: ['@stylistic/eslint-plugin'],
  categories: {
    correctness: 'warn',
  },
  env: {
    builtin: true,
    browser: true,
    webextensions: true,
  },
  options: {
    // Oxlint equivalent of `eslint-comments/no-unused-disable`.
    reportUnusedDisableDirectives: 'warn',
    typeAware: true,
  },
  rules: {
    /**
     * ESLint
     *
     * @see
     * https://github.com/eslint/eslint/blob/main/packages/js/src/configs/eslint-recommended.js
     */
    'array-callback-return': 'warn',
    curly: ['warn', 'all'],
    eqeqeq: ['warn', 'always'],
    'no-console': ['warn', { allow: ['error'] }],
    'no-constant-binary-expression': 'warn',
    'no-constant-condition': ['warn', { checkLoops: false }],
    'no-debugger': 'warn',
    'no-else-return': 'warn',
    'no-implicit-coercion': 'warn',
    'no-inline-comments': 'warn',
    'no-multi-assign': 'warn',
    'no-multi-str': 'warn',
    'no-nested-ternary': 'warn',
    'no-return-assign': 'warn',
    'no-undef': 'warn',
    'no-unneeded-ternary': ['warn', { defaultAssignment: false }],
    'no-unreachable': 'warn',
    'no-unused-vars': ['warn', { args: 'after-used', vars: 'all' }],
    'no-useless-constructor': 'warn',
    'no-var': 'warn',
    'no-warning-comments': [
      'warn',
      { terms: ['fixme', 'todo', 'hack', 'review', 'xxx'] },
    ],
    'no-throw-literal': 'warn',
    'prefer-const': 'warn',
    'prefer-template': 'warn',
    'require-await': 'warn',
    'require-yield': 'warn',

    /**
     * ESLint Stylistic
     *
     * @see
     * https://eslint.style/rules
     */
    '@stylistic/lines-between-class-members': [
      'warn',
      'always',
      { exceptAfterSingleLine: true },
    ],
    '@stylistic/padding-line-between-statements': [
      'warn',
      { blankLine: 'always', prev: '*', next: 'return' },
      { blankLine: 'always', prev: ['const', 'let'], next: '*' },
      { blankLine: 'any', prev: ['const', 'let'], next: ['const', 'let'] },
      { blankLine: 'always', prev: '*', next: 'try' },
      { blankLine: 'always', prev: '*', next: 'if' },
      { blankLine: 'any', prev: 'if', next: 'if' },
    ],
    '@stylistic/spaced-comment': ['warn', 'always', { exceptions: ['-'] }],

    /**
     * eslint-plugin-import
     *
     * @see
     * https://github.com/benmosher/eslint-plugin-import
     */
    // Static analysis
    'import/no-absolute-path': 'warn',
    'import/no-dynamic-require': 'warn',
    'import/no-webpack-loader-syntax': 'warn',
    'import/no-self-import': 'warn',
    'import/no-cycle': 'warn',

    // Helpful warnings
    'import/no-mutable-exports': 'warn',

    // Module systems
    'import/no-amd': 'warn',

    // Style guide
    'import/first': 'warn',
    'import/no-namespace': 'warn',
    'import/newline-after-import': 'warn',
    'import/no-unassigned-import': [
      'warn',
      { allow: ['@total-typescript/ts-reset'] },
    ],
    'import/no-named-default': 'warn',
    'import/no-default-export': 'warn',
    'import/no-anonymous-default-export': 'warn',
  },
  overrides: [
    {
      // Config files are loaded through their default export.
      files: ['*.config.{js,ts}'],
      rules: {
        'import/no-default-export': 'off',
      },
    },
    {
      // Build scripts and tests run under Bun, not in the browser.
      files: ['scripts/**/*.ts', 'tests/**/*.ts', '*.config.{js,ts}'],
      env: {
        node: true,
      },
    },
    {
      files: ['**/*.{ts,tsx}'],
      rules: {
        'no-array-constructor': 'warn',
        'no-implied-eval': 'off',
        'no-throw-literal': 'off',
        'no-undef': 'off',
        'no-unreachable': 'off',
        'prefer-promise-reject-errors': 'off',
        'require-await': 'off',
        'typescript/adjacent-overload-signatures': 'warn',
        'typescript/array-type': 'warn',
        'typescript/await-thenable': 'warn',
        'typescript/ban-ts-comment': ['warn', { minimumDescriptionLength: 10 }],
        'typescript/ban-tslint-comment': 'warn',
        'typescript/ban-types': 'warn',
        'typescript/class-literal-property-style': 'warn',
        'typescript/consistent-generic-constructors': 'warn',
        'typescript/consistent-indexed-object-style': 'warn',

        /**
         * Overrides of `plugin:@typescript-eslint/stylistic`
         */
        // Disallow all Type Assertions. The default allows `as` assertions.
        'typescript/consistent-type-assertions': [
          'warn',
          { assertionStyle: 'never' },
        ],
        'typescript/consistent-type-definitions': 'warn',

        /**
         * Adding rules that are not part of the configs
         */
        // Ensure that type imports are imported with the `type` keyword.
        'typescript/consistent-type-imports': [
          'warn',
          {
            fixStyle: 'inline-type-imports',
            prefer: 'type-imports',
          },
        ],
        'typescript/dot-notation': 'warn',
        // Enforce using a particular method signature syntax.
        'typescript/method-signature-style': 'warn',
        'typescript/no-array-delete': 'warn',

        /**
         * Overrides of `plugin:@typescript-eslint/recommended-type-checked`
         */
        // Some false positives (e.g. `Please upload files up to ${filesize(maxSizeBytes)}`).
        'typescript/no-base-to-string': 'off',
        'typescript/no-confusing-non-null-assertion': 'warn',
        'typescript/no-confusing-void-expression': 'warn',
        'typescript/no-deprecated': 'warn',
        'typescript/no-duplicate-enum-values': 'warn',
        'typescript/no-duplicate-type-constituents': 'warn',
        'typescript/no-dynamic-delete': 'warn',
        'typescript/no-explicit-any': 'warn',
        'typescript/no-extra-non-null-assertion': 'warn',
        'typescript/no-extraneous-class': 'warn',
        // Event listeners and extension callbacks routinely start async work.
        'typescript/no-floating-promises': 'off',
        'typescript/no-for-in-array': 'warn',
        'typescript/no-implied-eval': 'warn',
        'typescript/no-inferrable-types': 'warn',
        'typescript/no-invalid-void-type': 'warn',
        'typescript/no-meaningless-void-operator': 'warn',
        'typescript/no-misused-new': 'warn',
        // Passing an async function to `addEventListener` is intentional.
        'typescript/no-misused-promises': 'off',
        'typescript/no-mixed-enums': 'warn',
        'typescript/no-namespace': 'warn',
        'typescript/no-non-null-asserted-nullish-coalescing': 'warn',
        'typescript/no-non-null-asserted-optional-chain': 'warn',
        'typescript/no-non-null-assertion': 'warn',
        'typescript/no-redundant-type-constituents': 'warn',
        'typescript/no-this-alias': 'warn',
        'typescript/no-unnecessary-boolean-literal-compare': 'warn',

        /**
         * From `plugin:@typescript-eslint/strict-type-checked`
         */
        // Turning off due to false positives.
        // e.g.
        // - https://typescript-eslint.io/rules/no-unnecessary-condition/#when-not-to-use-it
        // - https://github.com/microsoft/TypeScript/issues/9998
        'typescript/no-unnecessary-condition': 'off',
        'typescript/no-unnecessary-template-expression': 'warn',
        'typescript/no-unnecessary-type-arguments': 'warn',
        'typescript/no-unnecessary-type-assertion': 'warn',
        'typescript/no-unnecessary-type-constraint': 'warn',
        'typescript/no-unsafe-argument': 'warn',
        'typescript/no-unsafe-assignment': 'warn',
        'typescript/no-unsafe-call': 'warn',
        'typescript/no-unsafe-declaration-merging': 'warn',
        'typescript/no-unsafe-enum-comparison': 'warn',
        'typescript/no-unsafe-member-access': 'warn',
        'typescript/no-unsafe-return': 'warn',

        /**
         * Overrides of `plugin:@typescript-eslint/recommended`
         */
        // Emulate the TypeScript style of exempting names starting with `_`.
        // https://typescript-eslint.io/rules/no-unused-vars/#what-benefits-does-this-rule-have-over-typescript
        'no-unused-vars': [
          'warn',
          {
            args: 'after-used',
            argsIgnorePattern: '^_',
            caughtErrors: 'all',
            caughtErrorsIgnorePattern: '^_',
            destructuredArrayIgnorePattern: '^_',
            ignoreRestSiblings: true,
            varsIgnorePattern: '^_',
          },
        ],
        'typescript/no-var-requires': 'warn',
        'typescript/non-nullable-type-assertion-style': 'warn',
        'typescript/only-throw-error': 'warn',
        'typescript/prefer-as-const': 'warn',
        // Require each enum member value to be explicitly initialized.
        'typescript/prefer-enum-initializers': 'warn',
        'typescript/prefer-for-of': 'warn',
        'typescript/prefer-function-type': 'warn',
        'typescript/prefer-includes': 'warn',
        'typescript/prefer-literal-enum-member': 'warn',
        'typescript/prefer-namespace-keyword': 'warn',
        'typescript/prefer-nullish-coalescing': [
          'warn',
          { ignorePrimitives: { string: true } },
        ],
        'typescript/prefer-optional-chain': 'warn',
        'typescript/prefer-promise-reject-errors': 'warn',
        'typescript/prefer-reduce-type-parameter': 'warn',
        'typescript/prefer-return-this-type': 'warn',
        'typescript/prefer-string-starts-ends-with': 'warn',
        'typescript/require-await': 'warn',
        'typescript/restrict-plus-operands': [
          'warn',
          {
            allowAny: false,
            allowBoolean: false,
            allowNullish: false,
            allowNumberAndString: false,
            allowRegExp: false,
          },
        ],
        'typescript/restrict-template-expressions': [
          'warn',
          { allowNumber: true },
        ],
        'typescript/triple-slash-reference': 'warn',
        'typescript/unbound-method': 'warn',
        'typescript/unified-signatures': 'warn',
        'typescript/use-unknown-in-catch-callback-variable': 'warn',
      },
    },
    {
      files: ['**/*.{test,spec}.{ts,tsx}'],
      rules: {
        'typescript/await-thenable': 'off',
        'typescript/require-await': 'off',
        'typescript/unbound-method': 'off',
      },
    },
  ],
});
