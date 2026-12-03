# Neuronix Metrics CLI

Stock data from [Neuronix Metrics](https://neuronixmetrics.online) in your terminal: quotes, price history, fundamentals, news, sentiment, forecasts and scores.

It is built for two kinds of users at once:

- **People** get colour, spinners, rounded tables and price charts.
- **AI agents and scripts** get plain JSON with no animation whenever output is piped, stable exit codes, a machine-readable `neuronix schema`, and unit-cost guards (`--dry-run`, `--max-units`).
- **MCP clients** such as Claude get every endpoint as a read-only tool through `neuronix mcp`.

![The neuronix logo](docs/screenshots/logo.png)

![Price history chart](docs/screenshots/history.png)

<details>
<summary>More screenshots</summary>

![Comparing quotes](docs/screenshots/quote.png)

![Sentiment gauges](docs/screenshots/sentiment.png)

</details>

All data in these screenshots is made up.

## Install

Requires Node.js 22 or newer.

```sh
npx neuronix quote AAPL         # run once without installing
npm install -g neuronix         # or install it: gives `neuronix` and the short `nmx`
```

The package is [`neuronix` on npm](https://www.npmjs.com/package/neuronix), and npm or npx is the way to install it. It needs Node 22 or later.

Installing straight from GitHub (`npm install -g github:0x8a7Y3V3/Neuronix-Metrics-CLI`) is only for trying unreleased changes. It needs `git` on your PATH, and it builds the CLI during install, so it can fail where npm cannot fetch the build tools. If it does, clone the repository and run `npm install && npm link` instead.

## Sign in

The API needs a Neuronix Metrics API key (Pro plan). Keys look like `nmx_<12 hex characters>_<secret>`.

```sh
neuronix auth login          # paste the key; it is checked (1 unit) and saved
neuronix auth status         # which key and API address are in use (free)
neuronix auth status --check # also shows units left this month (1 unit)
neuronix auth logout
```

The key is read from, in order:

1. `--api-key` (avoid this: flags show up in process lists),
2. the `NEURONIX_API_KEY` environment variable,
3. the config file `~/.config/neuronix/config.json` (or `$XDG_CONFIG_HOME/neuronix/`, or `%APPDATA%\neuronix\` on Windows; override with `NEURONIX_CONFIG`). It is written readable by you only.

The key is never printed in full and never written anywhere else.

## Commands

Units are charged per ticker, per request. Every data command takes one or more tickers (`AAPL MSFT` or `AAPL,MSFT`). Share classes use a dash (`BRK-B`, not `BRK.B`). Stocks only: ETFs and pension funds are not in the API. An unknown ticker fails with exit code 7 and is not charged.

| Command | Units | What |
| --- | ---: | --- |
| `quote` (`q`) | 1 | Latest price quote |
| `history` (`prices`) | 2 | Daily price history, charted. `--start`/`--end`, default the last year |
| `company` (`co`) | 1 | Company overview |
| `news` | 2 | Latest company news |
| `sentiment` | 2 | Company and market sentiment |
| `ratios` | 2 | Financial ratios |
| `financials` (`fin`) | 3 | Reported statements. `--period annual\|quarterly\|all` |
| `valuation` (`val`) | 3 | Valuation |
| `valuation-v2` (`val2`) | 6 | Valuation, model v2 |
| `research` | 4 | Research summary. `--category product\|customer\|customer_group\|supplier\|competitor\|distributor_partner\|geography\|dependency` |
| `fundamental-forecast` (`ff`) | 5 | Fundamentals forecast. `--horizon` 1 to 10 years (API default 5) |
| `forecast` | 6 | Price forecast; default range today to +30 days. `--horizon` 1 to 365 days |
| `score` | 8 | Neuronix score; default range the last year |

Dates are `YYYY-MM-DD`, `today`, or an offset from today such as `-30d`, `+2w`, `-6m`, `-1y`.

```sh
neuronix quote AAPL MSFT NVDA
neuronix history NVDA --start -6m
neuronix financials AAPL --period quarterly --limit 6
neuronix score AAPL --start 2026-01-01 --end today
neuronix ratios AAPL MSFT -o csv > ratios.csv
```

Other commands:

| Command | What |
| --- | --- |
| `auth login \| status \| logout` | Manage the API key |
| `endpoints` (`units`) | Every endpoint, its API path and its unit price |
| `api <path>` | GET any API v1 path, for endpoints this CLI does not wrap yet. Only paths are accepted, never full URLs, so the key only goes to the configured API |
| `schema` | JSON description of every command, option, output field and exit code |
| `mcp` | Run the MCP server for AI agents; see below |
| `holdings check \| upload \| template` | Portfolio files; see below |

Run `neuronix <command> --help` for every option.

## For AI agents and scripts

When stdout is not a terminal, output is JSON by default (force it anywhere with `--json`). There is no colour, no spinner and nothing on stderr unless something goes wrong. Start with:

```sh
neuronix schema          # everything below, as JSON
neuronix endpoints       # unit prices
```

Every data command prints one JSON object:

```json
{
  "ok": true,
  "schema_version": 1,
  "command": "quote",
  "request": { "tickers": ["AAPL", "MSFT"] },
  "units_estimated": 2,
  "results": [
    { "ticker": "AAPL", "ok": true, "data": { "...": "the API's data object" }, "meta": {}, "units_charged": 1 },
    { "ticker": "MSFT", "ok": false, "error": { "kind": "not-found", "code": "NOT_FOUND", "message": "Not found.", "retryable": false, "exit_code": 7 } }
  ],
  "usage": { "units_charged": 1, "quota_remaining": 9999, "quota_reset": "2027-01-01T00:00:00Z" }
}
```

`results[].data` is the API's own `data` object, unchanged. Errors that stop the whole run (no key, no plan, no units left, bad command line) come back as `{"ok": false, "error": {...}}` on stdout with the matching exit code.

Other formats: `-o jsonl` (one result per line, then a summary line) and `-o csv` (flat rows, one per ticker or per list item).

Guarding spend:

```sh
neuronix score AAPL MSFT --dry-run       # prints the requests and "units_estimated": 16, sends nothing
neuronix score AAPL MSFT --max-units 10  # refuses with exit code 12, sends nothing
```

Rate limits (`429 API_RATE_LIMITED`) are retried automatically, honouring `Retry-After` (`--retries`, default 3). An exhausted quota (`429 API_QUOTA_EXHAUSTED`) is never retried.

### Exit codes

| Code | Name | Meaning |
| ---: | --- | --- |
| 0 | OK | Every requested ticker was answered |
| 1 | ERROR | Unexpected error, or an answer the CLI could not read |
| 2 | USAGE | Bad command line: unknown option, bad ticker, date or file |
| 3 | AUTH | No API key, or the key was not accepted |
| 4 | SUBSCRIPTION | The account has no plan with API access |
| 5 | QUOTA | This month's units are used up; do not retry |
| 6 | RATE_LIMITED | Still rate limited after retries; retry later |
| 7 | NOT_FOUND | The ticker or data does not exist |
| 8 | NETWORK | Could not reach the API, or it timed out |
| 9 | SERVER | The API had a problem after retries |
| 10 | PARTIAL | Some tickers answered, some failed; read each result's `ok` |
| 11 | NOT_AVAILABLE | The feature is not in the API yet (holdings upload) |
| 12 | OVER_BUDGET | The request could cost more than `--max-units` |

## MCP server for AI agents

`neuronix mcp` runs a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio. It gives agents one read-only tool per endpoint (`neuronix_quote`, `neuronix_history`, … `neuronix_score`), plus three free tools that send nothing: `neuronix_endpoints` (unit prices), `neuronix_auth_status` and `neuronix_holdings_check`.

Claude Code:

```sh
claude mcp add neuronix --env NEURONIX_API_KEY=nmx_xxxxxxxxxxxx_xxxxxxxxxxxxxxxx -- npx -y neuronix mcp
```

Claude Desktop and other clients (`claude_desktop_config.json` or the client's MCP settings):

```json
{
  "mcpServers": {
    "neuronix": {
      "command": "npx",
      "args": ["-y", "neuronix", "mcp", "--budget", "500"],
      "env": { "NEURONIX_API_KEY": "<your API key>" }
    }
  }
}
```

If you ran `neuronix auth login` on the same machine, the `env` entry can be left out.

Every data tool takes `tickers` (a list), the same dates and options as the command, and two guards: `dry_run` (show the requests and their cost, send nothing) and `max_units` (refuse if the call could cost more). The server adds its own limits:

| Option | What |
| --- | --- |
| `--max-units-per-call <n>` | Most units one tool call may cost (default 100) |
| `--budget <n>` | Most units the whole session may spend (default: no limit) |

Tool results are the same JSON envelope the CLI prints, so `results[].data` is the API's own data and `usage.quota_remaining` shows units left. Errors come back as tool errors with the same `error.code` values.

## Holdings (coming soon)

Uploading a portfolio for analysis is planned for Neuronix Metrics but is not in the API yet. The commands are here so files can be prepared now:

```sh
neuronix holdings template > holdings.csv  # example file
neuronix holdings check holdings.csv       # reads and checks it locally; nothing is sent
neuronix holdings upload holdings.csv      # checks it, then exits 11: not available yet
```

Files are CSV (comma, semicolon or tab) or JSON, with a `ticker` (or `symbol`) column and a `shares` (or `quantity`) column; `cost_basis` (or `avg_cost`) and `currency` are optional. Duplicate tickers are merged with a weighted average cost. Use `-` to read from stdin.

## Settings

| Variable | What |
| --- | --- |
| `NEURONIX_API_KEY` | API key |
| `NEURONIX_API_URL` | API base address (must be https). Default: `https://neuronixmetrics.online/api/v1`; API docs at https://neuronixmetrics.online/api/v1/docs/ |
| `NEURONIX_CONFIG` | Path of the config file |
| `NEURONIX_OUTPUT` | Default output format: `table`, `json`, `jsonl` or `csv` |
| `NO_COLOR` | Turn colour off |
| `NEURONIX_NO_ANIMATION` | Turn spinners off (also off when `CI` is set) |

## Development

Releasing a new version to npm is described in [docs/PUBLISHING.md](docs/PUBLISHING.md).


```sh
npm install        # also builds dist/neuronix.js and installs the git hooks
npm run verify     # typecheck, tests, build and the leak check
node dist/neuronix.js --help
```

Tests run against a made-up API (`test/helpers/fake-api.ts`); they never call the real one.

This is a public repository. A pre-commit hook runs `scripts/check-leaks.mjs`, which blocks keys, tokens, private addresses, internal host names and personal email addresses in files and commit messages. Put any project-specific strings it should also block in `.leakcheck.local.json` (`{"forbiddenStrings": [...]}`), which is gitignored. See [SECURITY.md](SECURITY.md) to report a problem.

## License

[MIT](LICENSE)
