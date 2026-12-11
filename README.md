# formula1-mcp

A mock **Formula 1** MCP server (Ferrari vs McLaren) for testing Okta's Agent Gateway. It is an unaffiliated demo: **all teams, drivers, results, and parts are fictional**, and nothing here is endorsed by or connected to any real team or organization.

- Transport: MCP Streamable HTTP, stateless, `POST /mcp`
- Health: `GET /health`
- Auth: `Authorization: Bearer <JWT>` issued by an Okta **custom authorization server** (validated by issuer, audience, expiry, signature via JWKS). The same code serves tokens obtained through XAA or STS.
- Data: in memory, resets on restart

## Tools

| Tool | Scopes (any one allows it) | Description |
|---|---|---|
| `list_teams`, `get_team` | `f1:read` | Team info |
| `list_drivers`, `get_driver_stats` | `f1:read` | Drivers and season stats |
| `get_race_results`, `get_lap_times` | `f1:read` | Race data |
| `get_standings` | `f1:standings:read`, `f1:read` | Driver and team standings |
| `get_parts_inventory` | `f1:parts:read`, `f1:read` | Car parts stock |
| `update_race_strategy` | `f1:strategy:write`, `f1:write` | Set pit stops and tires (in-memory) |
| `order_part` | `f1:parts:order`, `f1:write` | Place a fake parts order |
| `whoami` | any valid token | Shows `sub`, `act`, client id, scopes from the token |

Six scopes in total: the broad `f1:read` and `f1:write`, and four fine-grained ones. A fine-grained scope allows only its own tool, and the broad scopes still cover everything in their group, so you can start with the broad ones and tighten later without code changes. Tool-to-scope mapping lives in one table: `TOOL_SCOPES` in `src/tools.ts`.

Leave `REQUIRED_SCOPES` empty when using fine-grained scopes, since it requires every listed scope on every token.

## Configuration (environment variables)

| Variable | Required | Purpose |
|---|---|---|
| `OKTA_ISSUER` | yes | Custom authorization server issuer, e.g. `https://your-org.okta.com/oauth2/<id>` |
| `MCP_AUDIENCE` | yes | Expected `aud`, e.g. `api://formula1-mcp` |
| `REQUIRED_SCOPES` | no | Scopes every token must carry (space or comma separated) |
| `REQUIRE_ACTOR` | no | `true` rejects tokens that don't name the acting agent (`act.sub`), enforcing user plus agent. Turn on after `whoami` confirms Okta sends `act` |
| `PORT` | no | Defaults to 3000 |
| `AUTH_DISABLED` | no | `true` turns token validation off. **Local development only.** |

Never commit real values. Set them in your shell or the Render dashboard.

## Run locally

```bash
npm install
AUTH_DISABLED=true npm run dev        # no auth, local only
```

## Test

```bash
npm run smoke
```

The smoke test builds the server, starts a local JWKS endpoint, signs test tokens, and checks authentication, scope enforcement, all tools, and `whoami`. It needs no Okta tenant.

## Deploy on Render

1. Push this folder to its own GitHub repo.
2. In Render: New > Blueprint, pick the repo (it reads `render.yaml`).
3. Set `OKTA_ISSUER` in the dashboard.
4. Register `https://<your-service>.onrender.com/mcp` as an MCP server in Okta.

`render.yaml` uses the Starter plan because the free tier sleeps and can time out the gateway.

## Okta side (summary)

Custom authorization server with audience `api://formula1-mcp` and scopes `f1:read`, `f1:write`, `f1:standings:read`, `f1:parts:read`, `f1:parts:order`, and `f1:strategy:write`. See `../docs/OKTA_SETUP.md`.
