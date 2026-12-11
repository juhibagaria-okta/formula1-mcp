// Smoke test: local JWKS + signed tokens, no Okta needed. Run with `npm run smoke`.
import http from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const AUDIENCE = "api://formula1-mcp";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };

const jwksServer = http.createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ keys: [jwk] }));
});
await new Promise((r) => jwksServer.listen(0, r));
const issuer = "https://issuer.test/oauth2/aus-test";
const jwksUri = `http://127.0.0.1:${jwksServer.address().port}/keys`;

const { createApp } = await import("../dist/app.js");
const app = createApp({ issuer, audience: AUDIENCE, requiredScopes: [], jwksUri, disabled: false });
const appServer = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
const base = `http://127.0.0.1:${appServer.address().port}`;

const mint = (claims, opts = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setIssuer(opts.issuer ?? issuer)
    .setAudience(opts.audience ?? AUDIENCE)
    .setSubject("alice@example.com")
    .setExpirationTime(opts.exp ?? "5m")
    .sign(privateKey);

let n = 0;
let failed = 0;
const check = (name, cond, extra = "") => {
  n++;
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`);
};

const rpc = async (token, method, params = {}, id = 1) => {
  const r = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await r.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
};
const call = (token, name, args = {}) => rpc(token, "tools/call", { name, arguments: args });
const text = (r) => r.body?.result?.content?.[0]?.text ?? "";

const readTok = await mint({ scp: ["f1:read"], cid: "agent-client", act: { sub: "formula1-agent" } });
const writeTok = await mint({ scp: ["f1:read", "f1:write"], cid: "agent-client" });

// health
check("GET /health", (await (await fetch(`${base}/health`)).json()).status === "ok");

// auth
check("no token -> 401", (await rpc(null, "tools/list")).status === 401);
check("garbage token -> 401", (await rpc("not.a.jwt", "tools/list")).status === 401);
check("wrong audience -> 401", (await rpc(await mint({ scp: ["f1:read"] }, { audience: "api://other" }), "tools/list")).status === 401);
check("wrong issuer -> 401", (await rpc(await mint({ scp: ["f1:read"] }, { issuer: "https://evil.test" }), "tools/list")).status === 401);
check("expired token -> 401", (await rpc(await mint({ scp: ["f1:read"] }, { exp: Math.floor(Date.now() / 1000) - 60 }), "tools/list")).status === 401);

// tools
const list = await rpc(readTok, "tools/list");
const names = (list.body?.result?.tools ?? []).map((t) => t.name);
check("tools/list returns 11 tools", names.length === 11, JSON.stringify(names));

check("read tool works with f1:read", text(await call(readTok, "list_teams")).includes("ferrari"));
check("standings works", text(await call(readTok, "get_standings")).includes("drivers"));
check("race results", text(await call(readTok, "get_race_results", { raceId: "r1" })).includes("Desert Grand Prix"));
check("unknown driver is a tool error", (await call(readTok, "get_driver_stats", { driverId: "nope" })).body?.result?.isError === true);

const denied = await call(readTok, "order_part", { teamId: "ferrari", partId: "ferrari-p2", quantity: 1 });
check("write tool denied without f1:write", denied.body?.result?.isError === true && text(denied).includes("f1:write"), text(denied));
const allowed = await call(writeTok, "order_part", { teamId: "ferrari", partId: "ferrari-p2", quantity: 2 });
check("write tool works with f1:write", text(allowed).includes("ORD-") && text(allowed).includes("360000"), text(allowed));
const strat = await call(writeTok, "update_race_strategy", { teamId: "mclaren", raceId: "r2", plannedStops: 2, tires: ["soft", "medium", "hard"] });
check("update_race_strategy works", text(strat).includes("plannedStops"), text(strat));

const who = JSON.parse(text(await call(readTok, "whoami")));
check("whoami shows sub, act and scopes", who.sub === "alice@example.com" && who.act?.sub === "formula1-agent" && who.scopes.includes("f1:read"), JSON.stringify(who));
// fine-grained scopes
const ordersOnly = await mint({ scp: ["f1:parts:order"], cid: "agent-client" });
check("f1:parts:order allows order_part", text(await call(ordersOnly, "order_part", { teamId: "mclaren", partId: "mclaren-p2", quantity: 1 })).includes("ORD-"));
check("f1:parts:order does not allow update_race_strategy", (await call(ordersOnly, "update_race_strategy", { teamId: "mclaren", raceId: "r1", plannedStops: 1, tires: ["soft", "hard"] })).body?.result?.isError === true);
check("f1:parts:order does not allow reads", (await call(ordersOnly, "list_teams")).body?.result?.isError === true);
const stratOnly = await mint({ scp: ["f1:strategy:write"], cid: "agent-client" });
check("f1:strategy:write allows update_race_strategy", text(await call(stratOnly, "update_race_strategy", { teamId: "ferrari", raceId: "r1", plannedStops: 1, tires: ["soft", "hard"] })).includes("plannedStops"));
check("f1:strategy:write does not allow order_part", (await call(stratOnly, "order_part", { teamId: "ferrari", partId: "ferrari-p2", quantity: 1 })).body?.result?.isError === true);
const standingsOnly = await mint({ scp: ["f1:standings:read"], cid: "agent-client" });
check("f1:standings:read allows get_standings", text(await call(standingsOnly, "get_standings")).includes("drivers"));
check("f1:standings:read does not allow get_parts_inventory", (await call(standingsOnly, "get_parts_inventory", { teamId: "ferrari" })).body?.result?.isError === true);
const partsRead = await mint({ scp: ["f1:parts:read"], cid: "agent-client" });
check("f1:parts:read allows get_parts_inventory", text(await call(partsRead, "get_parts_inventory", { teamId: "ferrari" })).includes("Front wing"));
check("f1:parts:read does not allow get_standings", (await call(partsRead, "get_standings")).body?.result?.isError === true);

check("whoami never returns the token", !text(await call(readTok, "whoami")).includes(readTok));

check("GET /mcp -> 405", (await fetch(`${base}/mcp`)).status === 405);

// REQUIRE_ACTOR: the server insists on user (sub) plus agent (act.sub)
const strictApp = createApp({ issuer, audience: AUDIENCE, requiredScopes: [], jwksUri, requireActor: true, disabled: false });
const strictServer = await new Promise((r) => { const s = strictApp.listen(0, () => r(s)); });
const strictBase = `http://127.0.0.1:${strictServer.address().port}`;
const strictRpc = (token) =>
  fetch(`${strictBase}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
check("REQUIRE_ACTOR rejects token without act", (await strictRpc(writeTok)).status === 403);
check("REQUIRE_ACTOR rejects act without sub", (await strictRpc(await mint({ scp: ["f1:read"], act: {} }))).status === 403);
check("REQUIRE_ACTOR accepts user + agent token", (await strictRpc(readTok)).status === 200);
strictServer.close();

// Several accepted audiences (MCP_AUDIENCE can list more than one)
const multiApp = createApp({ issuer, audience: [AUDIENCE, "https://example.test/mcp"], requiredScopes: [], jwksUri, disabled: false });
const multiServer = await new Promise((r) => { const s = multiApp.listen(0, () => r(s)); });
const multiRpc = (token) =>
  fetch(`http://127.0.0.1:${multiServer.address().port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
check("multi-audience accepts first audience", (await multiRpc(readTok)).status === 200);
check("multi-audience accepts second audience", (await multiRpc(await mint({ scp: ["f1:read"] }, { audience: "https://example.test/mcp" }))).status === 200);
check("multi-audience still rejects others", (await multiRpc(await mint({ scp: ["f1:read"] }, { audience: "api://other" }))).status === 401);
multiServer.close();

// Per-team scoping: ENFORCE_TEAM_SCOPING with a "team" claim
const teamApp = createApp({ issuer, audience: AUDIENCE, requiredScopes: [], jwksUri, enforceTeamScoping: true, teamClaim: "team", disabled: false });
const teamServer = await new Promise((r) => { const s = teamApp.listen(0, () => r(s)); });
const teamBase = `http://127.0.0.1:${teamServer.address().port}`;
const tcall = async (token, name, args = {}) => {
  const r = await fetch(`${teamBase}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return (await r.json()).result;
};
const body = (r) => r?.content?.[0]?.text ?? "";
const isErr = (r) => r?.isError === true;

const ferrariUser = await mint({ scp: ["f1:read", "f1:write"], team: "ferrari" });
const mclarenUser = await mint({ scp: ["f1:read", "f1:write"], team: "mclaren" });
const bothUser = await mint({ scp: ["f1:read", "f1:write"], team: ["ferrari", "mclaren"] });
const allUser = await mint({ scp: ["f1:read", "f1:write"], team: "all" });
const noTeamUser = await mint({ scp: ["f1:read", "f1:write"] });

check("team: ferrari user reads own parts", body(await tcall(ferrariUser, "get_parts_inventory", { teamId: "ferrari" })).includes("Front wing"));
check("team: ferrari user denied McLaren parts", isErr(await tcall(ferrariUser, "get_parts_inventory", { teamId: "mclaren" })));
check("team: ferrari user denied ordering for McLaren", isErr(await tcall(ferrariUser, "order_part", { teamId: "mclaren", partId: "mclaren-p2", quantity: 1 })));
check("team: ferrari user orders for Ferrari", body(await tcall(ferrariUser, "order_part", { teamId: "ferrari", partId: "ferrari-p2", quantity: 1 })).includes("ORD-"));
check("team: ferrari user denied McLaren strategy", isErr(await tcall(ferrariUser, "update_race_strategy", { teamId: "mclaren", raceId: "r1", plannedStops: 1, tires: ["soft", "hard"] })));
const fTeams = body(await tcall(ferrariUser, "list_teams"));
check("team: list_teams shows only Ferrari", fTeams.includes("ferrari") && !fTeams.includes("mclaren"), fTeams);
const fDrivers = body(await tcall(ferrariUser, "list_drivers"));
check("team: list_drivers shows only Ferrari drivers", fDrivers.includes("fer-1") && !fDrivers.includes("mcl-1"), fDrivers);
check("team: McLaren driver stats denied for Ferrari user", isErr(await tcall(ferrariUser, "get_driver_stats", { driverId: "mcl-1" })));
check("team: McLaren lap times denied for Ferrari user", isErr(await tcall(ferrariUser, "get_lap_times", { raceId: "r1", driverId: "mcl-1" })));
check("team: own driver lap times allowed", body(await tcall(ferrariUser, "get_lap_times", { raceId: "r1", driverId: "fer-1" })).includes("laps"));
check("team: race results stay public", body(await tcall(ferrariUser, "get_race_results", { raceId: "r1" })).includes("mcl-1"));
check("team: standings stay public", body(await tcall(ferrariUser, "get_standings")).includes("mclaren"));
check("team: McLaren user sees McLaren, not Ferrari", body(await tcall(mclarenUser, "get_parts_inventory", { teamId: "mclaren" })).includes("Front wing") && isErr(await tcall(mclarenUser, "get_parts_inventory", { teamId: "ferrari" })));
const bTeams = body(await tcall(bothUser, "list_teams"));
check("team: array claim grants both teams", bTeams.includes("ferrari") && bTeams.includes("mclaren"));
const aTeams = body(await tcall(allUser, "list_teams"));
check("team: 'all' grants both teams", aTeams.includes("ferrari") && aTeams.includes("mclaren"));
check("team: no team claim is denied", isErr(await tcall(noTeamUser, "get_parts_inventory", { teamId: "ferrari" })) && isErr(await tcall(noTeamUser, "list_teams")));
check("team: no team claim still reads public data", body(await tcall(noTeamUser, "get_standings")).includes("drivers"));
const whoTeam = JSON.parse(body(await tcall(ferrariUser, "whoami")));
check("team: whoami reports team access", whoTeam.teamScopingEnforced === true && whoTeam.accessibleTeams.join() === "ferrari" && whoTeam.teams.join() === "ferrari", JSON.stringify(whoTeam));
check("team: scopes still apply on top", isErr(await tcall(await mint({ scp: ["f1:read"], team: "ferrari" }), "order_part", { teamId: "ferrari", partId: "ferrari-p2", quantity: 1 })));
teamServer.close();

console.log(`\n${n - failed}/${n} checks passed`);
appServer.close();
jwksServer.close();
process.exit(failed ? 1 : 0);
