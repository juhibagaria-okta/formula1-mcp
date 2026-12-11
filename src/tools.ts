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

const teamId = z.enum(["ferrari", "mclaren"]).describe("Team id: 'ferrari' or 'mclaren'.");
const tire = z.enum(["soft", "medium", "hard"]);

const ok = (data: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: message }] });

/** Returns an error result if the caller's token lacks the scope this tool needs. */
function denied(tool: string, extra: Extra): CallToolResult | undefined {
  const allowed = TOOL_SCOPES[tool];
  if (!allowed) return undefined;
  const scopes = extra.authInfo?.scopes ?? [];
  return allowed.some((s) => scopes.includes(s))
    ? undefined
    : fail(`Forbidden: tool '${tool}' requires one of these scopes: ${allowed.join(", ")}.`);
}

export function registerTools(server: McpServer) {
  server.registerTool(
    "list_teams",
    { description: "List both Formula 1 teams (Ferrari and McLaren) with base and team principal." },
    async (extra: Extra) => denied("list_teams", extra) ?? ok(teams),
  );

  server.registerTool(
    "get_team",
    { description: "Get one team's details together with its drivers.", inputSchema: { teamId } },
    async ({ teamId: id }, extra: Extra) => {
      const d = denied("get_team", extra);
      if (d) return d;
      const team = teams.find((t) => t.id === id);
      return team ? ok({ ...team, drivers: drivers.filter((x) => x.teamId === id) }) : fail(`Unknown team '${id}'.`);
    },
  );

  server.registerTool(
    "list_drivers",
    {
      description: "List drivers, optionally filtered by team.",
      inputSchema: { teamId: teamId.optional() },
    },
    async ({ teamId: id }, extra: Extra) =>
      denied("list_drivers", extra) ?? ok(drivers.filter((x) => !id || x.teamId === id)),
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
      return driver ? ok({ ...driver, ...driverStats(driverId) }) : fail(`Unknown driver '${driverId}'.`);
    },
  );

  server.registerTool(
    "get_race_results",
    {
      description: "Get the finishing order and points for one race.",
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
      description: "Get lap-by-lap times and tire compound for one driver in one race.",
      inputSchema: { raceId: z.string(), driverId: z.string() },
    },
    async ({ raceId, driverId }, extra: Extra) => {
      const d = denied("get_lap_times", extra);
      if (d) return d;
      const race = findRace(raceId);
      if (!race) return fail(`Unknown race '${raceId}'.`);
      if (!findDriver(driverId)) return fail(`Unknown driver '${driverId}'.`);
      return ok({ raceId, driverId, laps: lapTimes(race, driverId) });
    },
  );

  server.registerTool(
    "get_parts_inventory",
    { description: "List a team's car parts with stock and unit cost.", inputSchema: { teamId } },
    async ({ teamId: id }, extra: Extra) =>
      denied("get_parts_inventory", extra) ?? ok(parts.filter((p) => p.teamId === id)),
  );

  server.registerTool(
    "get_standings",
    { description: "Get the driver and team championship standings across all races." },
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
      const d = denied("update_race_strategy", extra);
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
      const d = denied("order_part", extra);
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
        "Show which caller identity reached this server: user (sub), acting agent (act), client id and scopes from the validated token. Never returns the token itself.",
    },
    async (extra: Extra) => {
      const claims = (extra.authInfo?.extra?.claims ?? {}) as Partial<CallerClaims>;
      return ok({
        sub: claims.sub,
        act: claims.act ?? null,
        clientId: claims.cid,
        userId: claims.uid,
        scopes: claims.scopes ?? [],
        issuer: claims.iss,
        audience: claims.aud,
        expiresAt: claims.exp,
      });
    },
  );
}

export { races };
