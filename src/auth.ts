import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTPayload } from "jose";

export interface AuthConfig {
  /** Okta custom authorization server issuer URL, e.g. https://example.okta.com/oauth2/aus123 */
  issuer: string;
  /** Accepted `aud` value(s), e.g. api://formula1-mcp. A token is accepted if its aud matches any of them. */
  audience: string | string[];
  /** Scopes the token must carry to be accepted at all (optional). */
  requiredScopes: string[];
  /** Reject tokens that do not name the acting agent (`act.sub`). Enforces "user plus agent". */
  requireActor?: boolean;
  /** Restrict team-specific tools to the teams named in the token's team claim. */
  enforceTeamScoping?: boolean;
  /** Name of the token claim that carries the user's team(s). Defaults to "team". */
  teamClaim?: string;
  /** Override for tests. Defaults to `${issuer}/v1/keys`. */
  jwksUri?: string;
  /** Local development only. Skips validation entirely. */
  disabled: boolean;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const disabled = env.AUTH_DISABLED === "true";
  const issuer = env.OKTA_ISSUER ?? "";
  // MCP_AUDIENCE may hold several values separated by commas or spaces.
  const audiences = (env.MCP_AUDIENCE ?? "").split(/[\s,]+/).filter(Boolean);
  const audience = audiences.length > 1 ? audiences : (audiences[0] ?? "");
  if (!disabled && (!issuer || audiences.length === 0)) {
    throw new Error("OKTA_ISSUER and MCP_AUDIENCE are required (or set AUTH_DISABLED=true for local development only).");
  }
  return {
    issuer,
    audience,
    requiredScopes: (env.REQUIRED_SCOPES ?? "").split(/[\s,]+/).filter(Boolean),
    requireActor: env.REQUIRE_ACTOR === "true",
    enforceTeamScoping: env.ENFORCE_TEAM_SCOPING === "true",
    teamClaim: env.TEAM_CLAIM || "team",
    jwksUri: env.JWKS_URI || undefined,
    disabled,
  };
}

export interface CallerClaims {
  sub?: string;
  /** RFC 8693 actor claim, present when an agent acts on behalf of the user. */
  act?: unknown;
  cid?: string;
  uid?: string;
  iss?: string;
  aud?: unknown;
  exp?: number;
  scopes: string[];
  /** Team ids from the team claim: "ferrari", "mclaren", or "all". Empty when absent. */
  teams: string[];
}

function scopesOf(payload: JWTPayload): string[] {
  const scp = payload.scp;
  if (Array.isArray(scp)) return scp.map(String);
  if (typeof scp === "string") return scp.split(" ").filter(Boolean);
  if (typeof payload.scope === "string") return payload.scope.split(" ").filter(Boolean);
  return [];
}

function teamsOf(payload: JWTPayload, teamClaim: string): string[] {
  const raw = payload[teamClaim];
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : [];
  return list.map((v) => String(v).trim().toLowerCase()).filter(Boolean);
}

export function claimsOf(payload: JWTPayload, teamClaim = "team"): CallerClaims {
  return {
    teams: teamsOf(payload, teamClaim),
    sub: payload.sub,
    act: payload.act,
    cid: typeof payload.cid === "string" ? payload.cid : undefined,
    uid: typeof payload.uid === "string" ? payload.uid : undefined,
    iss: payload.iss,
    aud: payload.aud,
    exp: payload.exp,
    scopes: scopesOf(payload),
  };
}

function hasActorSub(act: unknown): boolean {
  return typeof act === "object" && act !== null && typeof (act as { sub?: unknown }).sub === "string";
}

/** Express middleware: validates the Bearer token and attaches `req.auth` (read by the MCP SDK). */
export function bearerAuth(config: AuthConfig) {
  const jwks = config.disabled
    ? undefined
    : createRemoteJWKSet(new URL(config.jwksUri ?? `${config.issuer.replace(/\/$/, "")}/v1/keys`));

  return async (req: Request, res: Response, next: NextFunction) => {
    if (config.disabled) {
      (req as any).auth = { token: "", clientId: "local-dev", scopes: ["f1:read", "f1:write"], extra: { claims: { sub: "local-dev", scopes: ["f1:read", "f1:write"], teams: ["all"] }, enforceTeamScoping: false } };
      return next();
    }

    const header = req.header("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return unauthorized(res, "missing_token");

    try {
      const { payload } = await jwtVerify(match[1], jwks!, {
        issuer: config.issuer,
        audience: config.audience,
      });
      const claims = claimsOf(payload, config.teamClaim);
      if (config.requireActor && !hasActorSub(claims.act)) {
        return unauthorized(res, "invalid_token", "token must name the acting agent (act.sub)", 403);
      }
      const missing = config.requiredScopes.filter((s) => !claims.scopes.includes(s));
      if (missing.length) return unauthorized(res, "insufficient_scope", `missing scope: ${missing.join(" ")}`, 403);

      (req as any).auth = {
        token: match[1],
        clientId: claims.cid ?? "unknown",
        scopes: claims.scopes,
        expiresAt: claims.exp,
        extra: { claims, enforceTeamScoping: config.enforceTeamScoping === true },
      };
      next();
    } catch (err) {
      // Log why, for the operator. Never log the token itself. Callers only see a generic error.
      logRejection(match[1], err);
      unauthorized(res, "invalid_token");
    }
  };
}

/** Logs the rejection reason plus the token's unverified iss/aud/sub-less metadata, never the token. */
function logRejection(token: string, err: unknown) {
  let iss: unknown;
  let aud: unknown;
  try {
    const p = decodeJwt(token);
    iss = p.iss;
    aud = p.aud;
  } catch {
    // Not a decodable JWT.
  }
  const e = err as { code?: string; claim?: string; message?: string };
  console.warn(
    `token rejected: code=${e.code ?? "unknown"} claim=${e.claim ?? "-"} message="${e.message ?? ""}" iss=${JSON.stringify(iss)} aud=${JSON.stringify(aud)}`,
  );
}

function unauthorized(res: Response, error: string, description?: string, status = 401) {
  res
    .status(status)
    .set("WWW-Authenticate", `Bearer error="${error}"${description ? `, error_description="${description}"` : ""}`)
    .json({ error, ...(description ? { error_description: description } : {}) });
}
