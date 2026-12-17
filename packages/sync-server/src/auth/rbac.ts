import crypto from "node:crypto";
import {
  createRemoteJWKSet,
  importSPKI,
  jwtVerify,
  SignJWT,
  type JWTPayload,
} from "jose";

export const RBAC_ROLES = [
  "org_admin",
  "lab_admin",
  "scientist",
  "reviewer",
  "viewer",
  "external_collaborator",
] as const;

export type RbacRole = (typeof RBAC_ROLES)[number];

export type Permission =
  | "org:manage"
  | "workspace:manage"
  | "member:manage"
  | "doc:read"
  | "doc:write"
  | "doc:delete"
  | "sync:pull"
  | "sync:push"
  | "blob:read"
  | "blob:write"
  | "audit:read"
  | "audit:export"
  | "audit:verify"
  | "signature:read"
  | "signature:submit_review"
  | "signature:witness"
  | "signature:lock";

export const ROLE_PERMISSIONS: Readonly<Record<RbacRole, ReadonlySet<Permission>>> = {
  org_admin: new Set<Permission>([
    "org:manage",
    "workspace:manage",
    "member:manage",
    "doc:read",
    "doc:write",
    "doc:delete",
    "sync:pull",
    "sync:push",
    "blob:read",
    "blob:write",
    "audit:read",
    "audit:export",
    "audit:verify",
    "signature:read",
    "signature:submit_review",
    "signature:witness",
    "signature:lock",
  ]),
  lab_admin: new Set<Permission>([
    "workspace:manage",
    "member:manage",
    "doc:read",
    "doc:write",
    "doc:delete",
    "sync:pull",
    "sync:push",
    "blob:read",
    "blob:write",
    "audit:read",
    "audit:export",
    "audit:verify",
    "signature:read",
    "signature:submit_review",
    "signature:witness",
    "signature:lock",
  ]),
  scientist: new Set<Permission>([
    "doc:read",
    "doc:write",
    "sync:pull",
    "sync:push",
    "blob:read",
    "blob:write",
    "audit:read",
    "signature:read",
    "signature:submit_review",
  ]),
  reviewer: new Set<Permission>([
    "doc:read",
    "sync:pull",
    "blob:read",
    "audit:read",
    "audit:export",
    "audit:verify",
    "signature:read",
    "signature:submit_review",
    "signature:witness",
    "signature:lock",
  ]),
  viewer: new Set<Permission>([
    "doc:read",
    "sync:pull",
    "blob:read",
    "audit:read",
    "signature:read",
  ]),
  external_collaborator: new Set<Permission>([
    "doc:read",
    "doc:write",
    "sync:pull",
    "sync:push",
    "blob:read",
    "blob:write",
    "signature:read",
  ]),
};

export interface AuthPrincipal {
  userId: string;
  email: string;
  displayName: string;
  orgId: string;
  workspaceId: string;
  role: RbacRole;
  scopes?: readonly Permission[];
  authMethod: "jwt" | "api_token";
  tokenId?: string;
}

export class AuthError extends Error {
  readonly statusCode: 401 | 403;
  readonly code: string;

  constructor(statusCode: 401 | 403, code: string, message: string) {
    super(message);
    this.name = "AuthError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ScopedApiTokenRecord {
  tokenId: string;
  tokenHash: string;
  userId: string;
  email: string;
  displayName: string;
  orgId: string;
  workspaceId: string;
  role: RbacRole;
  scopes: readonly Permission[];
  expiresAt: string;
  revoked: boolean;
}

/**
 * In-memory (or DB-backed adapter) store for scoped API tokens (`pstash_tok_*`).
 * Only SHA-256 hashes of raw tokens are retained.
 */
export class ScopedApiTokenStore {
  private readonly tokensByHash = new Map<string, ScopedApiTokenRecord>();

  static hashToken(rawToken: string): string {
    return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
  }

  issueToken(params: {
    userId: string;
    email: string;
    displayName: string;
    orgId: string;
    workspaceId: string;
    role: RbacRole;
    scopes?: readonly Permission[];
    ttlSeconds?: number;
  }): { rawToken: string; record: ScopedApiTokenRecord } {
    const rawSecret = crypto.randomBytes(24).toString("base64url");
    const rawToken = `pstash_tok_${rawSecret}`;
    const tokenHash = ScopedApiTokenStore.hashToken(rawToken);
    const ttlMs = (params.ttlSeconds ?? 3600 * 24 * 30) * 1000;
    const rolePerms = ROLE_PERMISSIONS[params.role];
    const scopes = (params.scopes ?? Array.from(rolePerms)).filter((perm) =>
      rolePerms.has(perm),
    );

    const record: ScopedApiTokenRecord = {
      tokenId: crypto.randomUUID(),
      tokenHash,
      userId: params.userId,
      email: params.email,
      displayName: params.displayName,
      orgId: params.orgId,
      workspaceId: params.workspaceId,
      role: params.role,
      scopes,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      revoked: false,
    };
    this.tokensByHash.set(tokenHash, record);
    return { rawToken, record };
  }

  revokeToken(tokenId: string): boolean {
    for (const rec of this.tokensByHash.values()) {
      if (rec.tokenId === tokenId) {
        rec.revoked = true;
        return true;
      }
    }
    return false;
  }

  verify(rawToken: string): AuthPrincipal {
    const candidateHash = ScopedApiTokenStore.hashToken(rawToken);
    const record = this.tokensByHash.get(candidateHash);
    if (!record) {
      throw new AuthError(401, "invalid_api_token", "Unrecognized API token");
    }

    const expectedBuf = Buffer.from(record.tokenHash, "hex");
    const actualBuf = Buffer.from(candidateHash, "hex");
    if (
      expectedBuf.length !== actualBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      throw new AuthError(401, "invalid_api_token", "API token digest mismatch");
    }

    if (record.revoked) {
      throw new AuthError(401, "revoked_api_token", "API token has been revoked");
    }
    if (Date.parse(record.expiresAt) <= Date.now()) {
      throw new AuthError(401, "expired_api_token", "API token has expired");
    }

    return {
      userId: record.userId,
      email: record.email,
      displayName: record.displayName,
      orgId: record.orgId,
      workspaceId: record.workspaceId,
      role: record.role,
      scopes: record.scopes,
      authMethod: "api_token",
      tokenId: record.tokenId,
    };
  }
}

export interface AuthVerifierConfig {
  /** Shared HMAC secret (HS256) for local/enterprise symmetric JWTs. */
  jwtHmacSecret?: string;
  /** Optional PEM-encoded SPKI public key (RS256/ES256). */
  jwtPublicKeyPem?: string;
  jwtPublicKeyAlg?: "RS256" | "ES256";
  /** Optional OIDC JWKS endpoint URL. */
  jwksUri?: string;
  issuer?: string;
  audience?: string;
  apiTokenStore?: ScopedApiTokenStore;
}

function isRbacRole(value: unknown): value is RbacRole {
  return typeof value === "string" && (RBAC_ROLES as readonly string[]).includes(value);
}

/**
 * Issues a signed HS256 JWT carrying pStash tenant + RBAC claims.
 */
export async function issueJwtToken(params: {
  secret: string;
  userId: string;
  email: string;
  displayName: string;
  orgId: string;
  workspaceId: string;
  role: RbacRole;
  scopes?: readonly Permission[];
  issuer?: string;
  audience?: string;
  expiresIn?: string;
}): Promise<string> {
  const key = new TextEncoder().encode(params.secret);
  const jwt = new SignJWT({
    email: params.email,
    name: params.displayName,
    org_id: params.orgId,
    workspace_id: params.workspaceId,
    role: params.role,
    ...(params.scopes ? { scopes: params.scopes } : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(params.userId)
    .setIssuedAt()
    .setExpirationTime(params.expiresIn ?? "2h");

  if (params.issuer) jwt.setIssuer(params.issuer);
  if (params.audience) jwt.setAudience(params.audience);
  return jwt.sign(key);
}

function claimsToPrincipal(payload: JWTPayload): AuthPrincipal {
  const userId = typeof payload.sub === "string" ? payload.sub : "";
  const orgId = typeof payload.org_id === "string" ? payload.org_id : "";
  const workspaceId =
    typeof payload.workspace_id === "string" ? payload.workspace_id : "";
  const email = typeof payload.email === "string" ? payload.email : "";
  const displayName =
    typeof payload.name === "string" ? payload.name : email || userId;
  const role = payload.role;

  if (!userId || !orgId || !workspaceId || !isRbacRole(role)) {
    throw new AuthError(
      401,
      "invalid_jwt_claims",
      "JWT is missing required sub, org_id, workspace_id, or valid role claim",
    );
  }

  let scopes: Permission[] | undefined;
  if (Array.isArray(payload.scopes)) {
    const roleSet = ROLE_PERMISSIONS[role];
    scopes = payload.scopes.filter(
      (s): s is Permission => typeof s === "string" && roleSet.has(s as Permission),
    );
  }

  return {
    userId,
    email,
    displayName,
    orgId,
    workspaceId,
    role,
    scopes,
    authMethod: "jwt",
  };
}

export class TokenVerifier {
  private readonly config: AuthVerifierConfig;
  private jwksResolver: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(config: AuthVerifierConfig) {
    this.config = config;
  }

  async verifyBearerToken(rawToken: string): Promise<AuthPrincipal> {
    if (!rawToken) {
      throw new AuthError(401, "missing_token", "Bearer token is required");
    }

    if (rawToken.startsWith("pstash_tok_")) {
      if (!this.config.apiTokenStore) {
        throw new AuthError(
          401,
          "api_tokens_disabled",
          "Scoped API token store is not configured",
        );
      }
      return this.config.apiTokenStore.verify(rawToken);
    }

    const verifyOpts = {
      ...(this.config.issuer ? { issuer: this.config.issuer } : {}),
      ...(this.config.audience ? { audience: this.config.audience } : {}),
    };

    try {
      if (this.config.jwksUri) {
        if (!this.jwksResolver) {
          this.jwksResolver = createRemoteJWKSet(new URL(this.config.jwksUri));
        }
        const { payload } = await jwtVerify(rawToken, this.jwksResolver, verifyOpts);
        return claimsToPrincipal(payload);
      }

      if (this.config.jwtPublicKeyPem) {
        const alg = this.config.jwtPublicKeyAlg ?? "RS256";
        const key = await importSPKI(
          this.config.jwtPublicKeyPem,
          alg,
        );
        const { payload } = await jwtVerify(rawToken, key, {
          ...verifyOpts,
          algorithms: [alg],
        });
        return claimsToPrincipal(payload);
      }

      if (this.config.jwtHmacSecret) {
        const key = new TextEncoder().encode(this.config.jwtHmacSecret);
        const { payload } = await jwtVerify(rawToken, key, {
          ...verifyOpts,
          algorithms: ["HS256"],
        });
        return claimsToPrincipal(payload);
      }
    } catch (err) {
      if (err instanceof AuthError) throw err;
      throw new AuthError(
        401,
        "invalid_jwt",
        `JWT verification failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    throw new AuthError(
      401,
      "auth_not_configured",
      "No JWT verification key or JWKS URI configured",
    );
  }

  async verifyAuthorizationHeader(
    authHeader: string | undefined,
  ): Promise<AuthPrincipal> {
    if (!authHeader) {
      throw new AuthError(401, "missing_authorization", "Missing Authorization header");
    }
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match) {
      throw new AuthError(
        401,
        "invalid_authorization_scheme",
        "Authorization header must use Bearer scheme",
      );
    }
    return this.verifyBearerToken(match[1].trim());
  }
}

export function hasPermission(
  principal: AuthPrincipal,
  permission: Permission,
): boolean {
  const rolePermissions = ROLE_PERMISSIONS[principal.role];
  if (!rolePermissions.has(permission)) {
    return false;
  }
  if (principal.scopes && principal.scopes.length > 0) {
    return principal.scopes.includes(permission);
  }
  if (principal.scopes && principal.scopes.length === 0) {
    return false;
  }
  return true;
}

export function assertPermission(
  principal: AuthPrincipal,
  permission: Permission,
): void {
  if (!hasPermission(principal, permission)) {
    throw new AuthError(
      403,
      "forbidden_permission",
      `Role '${principal.role}' lacks required permission '${permission}'`,
    );
  }
}

export function assertTenantAccess(
  principal: AuthPrincipal,
  orgId: string,
  workspaceId?: string,
): void {
  if (principal.orgId !== orgId) {
    throw new AuthError(
      403,
      "cross_org_forbidden",
      `Cross-organization access denied for org '${orgId}'`,
    );
  }
  if (workspaceId && principal.workspaceId !== workspaceId) {
    throw new AuthError(
      403,
      "cross_workspace_forbidden",
      `Cross-workspace access denied for workspace '${workspaceId}'`,
    );
  }
}
