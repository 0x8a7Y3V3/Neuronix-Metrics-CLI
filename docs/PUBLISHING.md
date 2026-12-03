# Publishing to npm

The package is published as [`neuronix`](https://www.npmjs.com/package/neuronix). It gives users `npx neuronix …`, `npm install -g neuronix`, and `npx -y neuronix mcp` for MCP clients.

The tarball holds only `dist/neuronix.js` (one bundled file with no runtime dependencies), `README.md` and `LICENSE`. `npm publish` runs `npm run verify` first (typecheck, tests, build, leak check) and stops if any step fails.

## First release (once, by the package owner)

npm only lets you set up trusted publishing for a package that already exists, so the first version is published by hand.

1. Sign in at [npmjs.com](https://www.npmjs.com), or create an account, and turn on two-factor authentication.
2. Publish from a clean checkout of `main`:

   ```sh
   git clone https://github.com/0x8a7Y3V3/Neuronix-Metrics-CLI.git
   cd Neuronix-Metrics-CLI
   npm ci
   npm login
   npm publish --access public   # asks for your 2FA code
   ```

3. npm may hold a new package's first version for review: the registry then shows only a `0.0.0-stage` placeholder. Approve it on npmjs.com under **Staged Packages** → **Approve**, or with `npm stage list` and `npm stage approve <stage-id>` (both ask for your 2FA code).
4. Check that it works: `npx -y neuronix@latest --version`.

The leak check that runs before publishing works in a zip download too; it reads `.gitignore` when there is no `.git` folder.

If npm refuses the name (for example as too close to an existing package), change `name` in `package.json` to a scoped name such as `@your-npm-user/neuronix`, publish, and update the `npx` lines in the README.

## Later releases, with provenance

Once GitHub Actions runs on the account, releases publish themselves from `.github/workflows/publish.yml` using npm trusted publishing. No npm token is stored anywhere, and each version gets a signed provenance statement that links it to the exact commit and workflow.

One-time setup on npmjs.com: package `neuronix` → Settings → Trusted publishing → GitHub Actions, with:

- Organization or user: `0x8a7Y3V3`
- Repository: `Neuronix-Metrics-CLI`
- Workflow filename: `publish.yml`

npm drops a new trusted-publishing setting that has not published within two days, so set it up only when Actions can run. Afterwards you can also turn on "Require two-factor authentication and disallow tokens" in the package settings.

Each release:

1. Bump the version: `npm version minor` (or `patch`/`major`). This commits and tags, for example `v0.3.0`.
2. `git push --follow-tags`
3. Create a GitHub release for the tag. The workflow checks that the tag matches `package.json`, runs the checks and publishes.

Until Actions is available, publish each release by hand as in steps 2 to 4 of the first release.
