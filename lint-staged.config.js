/**
 * @type {import('lint-staged').Configuration}
 */
const config = {
  '*.{js,cjs,ts,mts,tsx}': [
    'bun --bun oxlint --fix --deny-warnings',
    'bun --bun prettier --write',
  ],
  '*.{html,css,json}': ['bun --bun prettier --write'],
  '*.md': ['bun --bun prettier --write', 'bun --bun rumdl check --fix'],
};

export default config;
