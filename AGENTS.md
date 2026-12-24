# mobile-analysis

A CLI, library and GitHub Action that runs mobile checks (Playwright, Unlighthouse, Maestro) from one configuration and writes one evidence bundle.

## Boundaries

- Consumers describe their app in `mobile-analysis.config.json`. App-specific routes, selectors or scenarios never go into `src/`.
- One scenario drives both the browser run and the generated Maestro flow. A new step works in both or fails with a clear message.
- Unlighthouse and Maestro are optional external tools. A missing tool is reported as unavailable, never as passed.
- The bundle format (`analysis.json`, hashes, summary) is read by other repositories. Extend it, do not change existing fields.
- Other repositories install this package from git, which runs `prepare` without devDependencies. Whatever the build needs (`typescript`, `@types/node`) stays in `dependencies`.
- `action.yml` calls the same CLI and has no logic of its own. `pages/` presents bundles.

## Checks

`npm run ci`. `npm run setup:browsers` installs the browsers once. Tests run from `dist/`, so build before running a single test file.
