import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { CallerClaims } from "./auth.js";
import {
  driverStats,
  drivers,
  findDriver,
  findRace,
  lapTimes,
  orders,
  parts,
  POINTS,
  raceResults,
  races,
  strategies,
  teams,
  type TeamId,
} from "./data.js";

export const SCOPE_READ = "f1:read";
export const SCOPE_WRITE = "f1:write";

// Fine-grained scopes. Each is an alternative to the broad f1:read / f1:write.
export const SCOPE_STANDINGS_READ = "f1:standings:read";
export const SCOPE_PARTS_READ = "f1:parts:read";
export const SCOPE_PARTS_ORDER = "f1:parts:order";
export const SCOPE_STRATEGY_WRITE = "f1:strategy:write";

/**
 * Tool name -> scopes that allow it (any one is enough). null = any valid token.
 * Change scopes here only. Broad scopes keep working, so v1 setups don't break.
 */
export const TOOL_SCOPES: Record<string, string[] | null> = {
  list_teams: [SCOPE_READ],
  get_team: [SCOPE_READ],
  list_drivers: [SCOPE_READ],
  get_driver_stats: [SCOPE_READ],
  get_race_results: [SCOPE_READ],
  get_lap_times: [SCOPE_READ],
  get_standings: [SCOPE_STANDINGS_READ, SCOPE_READ],
  get_parts_inventory: [SCOPE_PARTS_READ, SCOPE_READ],
  update_race_strategy: [SCOPE_STRATEGY_WRITE, SCOPE_WRITE],
  order_part: [SCOPE_PARTS_ORDER, SCOPE_WRITE],
  whoami: null,
};

type Extra = { authInfo?: { scopes?: string[]; extra?: Record<string, unknown> } };

const ALL_TEAMS: TeamId[] = teams.map((t) => t.id);
const teamId = z.enum(["ferrari", "mclaren"]).describe("Team id: 'ferrari' or 'mclaren'.");
const tire = z.enum(["soft", "medium", "hard"]);

const ok = (data: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: message }] });

/** Returns an error result if the caller's token lacks every scope this tool accepts. */
function denied(tool: string, extra: Extra): CallToolResult | undefined {
  const allowed = TOOL_SCOPES[tool];
  if (!allowed) return undefined;
  const scopes = extra.authInfo?.scopes ?? [];
  return allowed.some((s) => scopes.includes(s))
    ? undefined
    : fail(`Forbidden: tool '${tool}' requires one of these scopes: ${allowed.join(", ")}.`);
}

/**
 * Per-team scoping (opt-in via ENFORCE_TEAM_SCOPING). When on, team-specific tools only
 * serve the teams named in the token's team claim ("ferrari", "mclaren", or "all").
 * Competition-wide data (race results, standings) is public and never restricted.
 */
function teamAccess(extra: Extra): { enforced: boolean; teams: TeamId[] } {
  if (extra.authInfo?.extra?.enforceTeamScoping !== true) return { enforced: false, teams: ALL_TEAMS };
  const claims = (extra.authInfo?.extra?.claims ?? {}) as Partial<CallerClaims>;
  const claimed = claims.teams ?? [];
  if (claimed.includes("all")) return { enforced: true, teams: ALL_TEAMS };
  return { enforced: true, teams: ALL_TEAMS.filter((id) => claimed.includes(id)) };
}

function teamDenied(extra: Extra, id: TeamId): CallToolResult | undefined {
  const access = teamAccess(extra);
  if (access.teams.includes(id)) return undefined;
  return fail(
    access.teams.length
      ? `Forbidden: your token grants team data for ${access.teams.join(", ")} only, not '${id}'.`
      : "Forbidden: team scoping is enforced and the token has no team claim.",
  );
}

export function registerTools(server: McpServer) {
  server.registerTool(
    "list_teams",
    { description: "List the Formula 1 teams you may access (Ferrari and McLaren) with base and team principal." },
    async (extra: Extra) => {
      const d = denied("list_teams", extra);
      if (d) return d;
      const access = teamAccess(extra);
      if (access.enforced && access.teams.length === 0) return teamDenied(extra, "ferrari")!;
      return ok(teams.filter((t) => access.teams.includes(t.id)));
    },
  );

  server.registerTool(
    "get_team",
    { description: "Get one team's details together with its drivers.", inputSchema: { teamId } },
    async ({ teamId: id }, extra: Extra) => {
      const d = denied("get_team", extra) ?? teamDenied(extra, id);
      if (d) return d;
      const team = teams.find((t) => t.id === id);
      return team ? ok({ ...team, drivers: drivers.filter((x) => x.teamId === id) }) : fail(`Unknown team '${id}'.`);
    },
  );

  server.registerTool(
    "list_drivers",
    {
      description: "List drivers, optionally filtered by team. Only returns teams you may access.",
      inputSchema: { teamId: teamId.optional() },
    },
    async ({ teamId: id }, extra: Extra) => {
      const d = denied("list_drivers", extra);
      if (d) return d;
      if (id) {
        const t = teamDenied(extra, id);
        if (t) return t;
        return ok(drivers.filter((x) => x.teamId === id));
      }
      const access = teamAccess(extra);
      if (access.enforced && access.teams.length === 0) return teamDenied(extra, "ferrari")!;
      return ok(drivers.filter((x) => access.teams.includes(x.teamId)));
    },
  );

  server.registerTool(
    "get_driver_stats",
    {
      description: "Get a driver's season points, wins and podiums.",
      inputSchema: { driverId: z.string().describe("Driver id such as 'fer-1' or 'mcl-2'. Use list_drivers to find ids.") },
    },
    async ({ driverId }, extra: Extra) => {
      const d = denied("get_driver_stats", extra);
      if (d) return d;
      const driver = findDriver(driverId);
      if (!driver) return fail(`Unknown driver '${driverId}'.`);
      return teamDenied(extra, driver.teamId) ?? ok({ ...driver, ...driverStats(driverId) });
    },
  );

  server.registerTool(
    "get_race_results",
    {
      description: "Get the finishing order and points for one race. Competition-wide, so it covers both teams.",
      inputSchema: { raceId: z.string().describe("Race id 'r1' to 'r6'.") },
    },
    async ({ raceId }, extra: Extra) => {
      const d = denied("get_race_results", extra);
      if (d) return d;
      const race = findRace(raceId);
      return race ? ok({ race: race.name, date: race.date, results: raceResults(race) }) : fail(`Unknown race '${raceId}'.`);
    },
  );

  server.registerTool(
    "get_lap_times",
    {
      description: "Get lap-by-lap times and tire compound for one driver in one race (team-private telemetry).",
      inputSchema: { raceId: z.string(), driverId: z.string() },
    },
    async ({ raceId, driverId }, extra: Extra) => {
      const d = denied("get_lap_times", extra);
      if (d) return d;
      const race = findRace(raceId);
      if (!race) return fail(`Unknown race '${raceId}'.`);
      const driver = findDriver(driverId);
      if (!driver) return fail(`Unknown driver '${driverId}'.`);
      return teamDenied(extra, driver.teamId) ?? ok({ raceId, driverId, laps: lapTimes(race, driverId) });
    },
  );

  server.registerTool(
    "get_parts_inventory",
    { description: "List a team's car parts with stock and unit cost (team-private).", inputSchema: { teamId } },
    async ({ teamId: id }, extra: Extra) =>
      denied("get_parts_inventory", extra) ?? teamDenied(extra, id) ?? ok(parts.filter((p) => p.teamId === id)),
  );

  server.registerTool(
    "get_standings",
    { description: "Get the driver and team championship standings across all races. Competition-wide." },
    async (extra: Extra) => {
      const d = denied("get_standings", extra);
      if (d) return d;
      const driverTable = drivers
        .map((x) => ({ driverId: x.id, driver: x.name, teamId: x.teamId, ...driverStats(x.id) }))
        .sort((a, b) => b.points - a.points);
      const teamTable = teams
        .map((t) => ({
          teamId: t.id,
          points: driverTable.filter((x) => x.teamId === t.id).reduce((s, x) => s + x.points, 0),
        }))
        .sort((a, b) => b.points - a.points);
      return ok({ pointsSystem: POINTS, drivers: driverTable, teams: teamTable });
    },
  );

  server.registerTool(
    "update_race_strategy",
    {
      description:
        "WRITE: set a team's planned pit stops and tire sequence for a race. Changes in-memory demo state only.",
      inputSchema: {
        teamId,
        raceId: z.string(),
        plannedStops: z.number().int().min(0).max(4),
        tires: z.array(tire).min(1).max(5),
      },
    },
    async ({ teamId: id, raceId, plannedStops, tires }, extra: Extra) => {
      const d = denied("update_race_strategy", extra) ?? teamDenied(extra, id);
      if (d) return d;
      if (!findRace(raceId)) return fail(`Unknown race '${raceId}'.`);
      if (tires.length > plannedStops + 1) return fail("A strategy needs at most plannedStops + 1 tire stints.");
      const strategy = { teamId: id as TeamId, raceId, plannedStops, tires };
      strategies.set(`${id}:${raceId}`, strategy);
      return ok(strategy);
    },
  );

  server.registerTool(
    "order_part",
    {
      description: "WRITE: order a car part for a team. Reduces nothing real; records a fake order in memory.",
      inputSchema: { teamId, partId: z.string().describe("Part id like 'ferrari-p2'. Use get_parts_inventory."), quantity: z.number().int().min(1).max(20) },
    },
    async ({ teamId: id, partId, quantity }, extra: Extra) => {
      const d = denied("order_part", extra) ?? teamDenied(extra, id);
      if (d) return d;
      const part = parts.find((p) => p.id === partId && p.teamId === id);
      if (!part) return fail(`Unknown part '${partId}' for team '${id}'.`);
      const order = {
        orderId: `ORD-${randomUUID().slice(0, 8).toUpperCase()}`,
        teamId: id as TeamId,
        partId,
        quantity,
        totalCostUsd: part.unitCostUsd * quantity,
      };
      orders.push(order);
      return ok(order);
    },
  );

  server.registerTool(
    "whoami",
    {
      description:
        "Show which caller identity reached this server: user (sub), acting agent (act), client id, scopes and team access from the validated token. Never returns the token itself.",
    },
    async (extra: Extra) => {
      const claims = (extra.authInfo?.extra?.claims ?? {}) as Partial<CallerClaims>;
      const access = teamAccess(extra);
      return ok({
        sub: claims.sub,
        act: claims.act ?? null,
        clientId: claims.cid,
        userId: claims.uid,
        scopes: claims.scopes ?? [],
        teams: claims.teams ?? [],
        teamScopingEnforced: access.enforced,
        accessibleTeams: access.teams,
        issuer: claims.iss,
        audience: claims.aud,
        expiresAt: claims.exp,
      });
    },
  );
}

export { races };
