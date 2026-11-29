# dsh-npm-update-notifier

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that reports newer `@deepseek-ai/dsh` releases from npm.

## Behavior

- Reads the installed `@deepseek-ai/dsh` version from the running CLI and compares it with the selected npm dist-tag (default: `latest`).
- Decides whether the installed version is published by looking it up in the registry's `versions` map, so a prerelease installed from `alpha` or `next` is not mistaken for a local build.
- **Settings → General → "DSH updates"** shows the installed version and publish date, the selected tag's version and publish date, the last check time, an **Up to date** / **Update available** / tag badge, a **Notify about** selector, a **Check now** button, and the upgrade command with a copy button.
- When a newer version exists on the selected tag, a dismissible notice appears in the top-right corner. It reappears only for a newer version on that tag.
- Host checks are cached for `checkIntervalMinutes` (default 60). Open pages re-read the cache every 6 hours.

Built for npm-installed DSH. A source launch resolves too; a packaged Desktop build may not, and then the row reports that the installed package could not be located.

`notifyTag` only controls which registry tag the plugin watches and suggests. It does not make npm track a tag: npm global installs record a resolved version, and `npm update -g` targets `latest` and can move a newer prerelease backwards. Each suggested command therefore names the selected tag explicitly.

## Install

From the repository:

```sh
dsh plugin --profile web add git+https://github.com/atirutw/dsh-npm-update-notifier
```

From a clone:

```sh
npm install --omit=dev
dsh plugin --profile web add /path/to/dsh-npm-update-notifier
```

Or in the Web GUI: **Plugins → Add plugin**, then pick the checkout directory. Restart DSH if the bundle does not load immediately.

## Configuration

```yaml
- id: dsh-npm-update-notifier
  name: dsh-npm-update-notifier
  config:
    checkIntervalMinutes: 120
    timeoutMs: 8000
    registryUrl: https://registry.npmjs.org
    packageName: "@deepseek-ai/dsh"
    notifyTag: alpha
```

| Field | Default | Meaning |
|---|---|---|
| `checkIntervalMinutes` | `60` | How long a successful check is reused. `0` checks on every request. |
| `timeoutMs` | `10000` | Registry timeout, clamped to 1–60 s. |
| `registryUrl` | `https://registry.npmjs.org` | Registry to query. |
| `packageName` | `@deepseek-ai/dsh` | Package to watch. |
| `notifyTag` | `latest` | Dist-tag to watch. The Settings row selector edits this field. |

## Notes

- The only network request is a `GET` for the npm packument. No telemetry.
- Notice dismissal is stored per browser, tag, and version in `localStorage`.
- The upgrade command is inferred from the install path (`npm`, `pnpm`, or `yarn` global layouts).
- Prerelease versions are ordered with semver rules.
- If the selected tag is missing or points to an unpublished version, the row reports it and falls back to no update rather than silently checking `latest`.
- Not affiliated with DeepSeek.

## Development

```sh
npm install
node --test
```

`index.js` is the Host half, `client.js` the browser half, `cordis.patch.yml` the loader patch.

## License

MIT. See [LICENSE](LICENSE).
