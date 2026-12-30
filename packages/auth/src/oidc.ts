import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
} from "node:crypto";
import type { CookieSigner } from "./cookies.js";
import { oidcGroupId, type OidcProviderSummary } from "./index.js";
import { safeSameOriginUrl } from "./return-to.js";
import { randomSecurityToken } from "./security-tokens.js";

export const OIDC_STATE_COOKIE_NAME = "musicociel_oidc_state";
const STATE_TTL_MS = 10 * 60 * 1000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;

export interface OidcClaimsConfig {
  id?: string;
  name?: string;
  email?: string;
  groups?: string;
}

export interface OidcProviderConfig {
  id: string;
  name?: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  scopes?: string[];
  claims?: OidcClaimsConfig;
  /** Optional explicit mapping from provider group claim values to app group IDs. */
  groupMapping?: Record<string, string>;
}

export interface OidcAuthIdentity {
  provider: string;
  subject: string;
  username?: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  /** Provider-scoped groups (`oidc:<provider>:<group>`) plus any explicitly mapped app groups. */
  groups: string[];
}

interface DiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
}

interface JwkEntry extends JsonWebKey {
  kid?: string;
  use?: string;
  alg?: string;
}

interface SignedPendingState {
  providerId: string;
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  returnTo: string;
  linkUserId?: string;
  reauthUserId?: string;
  inviteSecret?: string;
  expiresAt: number;
}

function base64UrlDecode(segment: string): Buffer {
  return Buffer.from(segment, "base64url");
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function parseCookieValue(
  cookieHeader: string | undefined,
  target: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== target) continue;
    const raw = part.slice(eq + 1).trim();
    if (!raw) return undefined;
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function mapVerifyAlg(jwtAlg: string): {
  algorithm: string | null;
  dsaEncoding?: "ieee-p1363";
} | null {
  switch (jwtAlg) {
    case "RS256":
      return { algorithm: "RSA-SHA256" };
    case "RS384":
      return { algorithm: "RSA-SHA384" };
    case "RS512":
      return { algorithm: "RSA-SHA512" };
    case "ES256":
      return { algorithm: "SHA256", dsaEncoding: "ieee-p1363" };
    case "ES384":
      return { algorithm: "SHA384", dsaEncoding: "ieee-p1363" };
    case "ES512":
      return { algorithm: "SHA512", dsaEncoding: "ieee-p1363" };
    case "EdDSA":
      return { algorithm: null };
    default:
      return null;
  }
}

export interface OidcManager {
  listProviders(): OidcProviderSummary[];
  hasProvider(id: string): boolean;
  startLogin(options: {
    providerId: string;
    redirectUri: string;
    returnTo?: string;
    linkUserId?: string;
    reauthUserId?: string;
    inviteSecret?: string;
    secureCookie?: boolean;
  }): Promise<{ authorizationUrl: string; stateCookie: string }>;
  handleCallback(options: {
    code: string;
    state: string;
    cookieHeader: string | undefined;
    secureCookie?: boolean;
  }): Promise<{
    identity: OidcAuthIdentity;
    providerId: string;
    returnTo: string;
    linkUserId?: string;
    reauthUserId?: string;
    inviteSecret?: string;
    clearStateCookie: string;
  }>;
}

export function createOidcManager(
  configs: readonly OidcProviderConfig[],
  options: {
    signer: CookieSigner;
    fetchImpl?: typeof fetch;
    now?: () => number;
  },
): OidcManager {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? (() => Date.now());
  const signer = options.signer;
  const providers = new Map<string, OidcProviderConfig>();
  for (const config of configs) {
    providers.set(config.id, config);
  }

  const discoveryCache = new Map<
    string,
    { doc: DiscoveryDoc; expiresAt: number }
  >();
  const jwksCache = new Map<string, { keys: JwkEntry[]; expiresAt: number }>();

  async function getDiscovery(
    config: OidcProviderConfig,
  ): Promise<DiscoveryDoc> {
    const cached = discoveryCache.get(config.id);
    if (cached && cached.expiresAt > now()) return cached.doc;
    const base = config.issuer.replace(/(?<!\/)\/+$/u, "");
    const url = `${base}/.well-known/openid-configuration`;
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(
        `OIDC discovery failed for "${config.id}" (${String(response.status)})`,
      );
    }
    const doc = (await response.json()) as Partial<DiscoveryDoc>;
    if (
      !doc.issuer ||
      !doc.authorization_endpoint ||
      !doc.token_endpoint ||
      !doc.jwks_uri
    ) {
      throw new Error(
        `OIDC discovery document for "${config.id}" is incomplete`,
      );
    }
    const complete: DiscoveryDoc = {
      issuer: doc.issuer,
      authorization_endpoint: doc.authorization_endpoint,
      token_endpoint: doc.token_endpoint,
      ...(doc.userinfo_endpoint
        ? { userinfo_endpoint: doc.userinfo_endpoint }
        : {}),
      jwks_uri: doc.jwks_uri,
    };
    discoveryCache.set(config.id, {
      doc: complete,
      expiresAt: now() + DISCOVERY_TTL_MS,
    });
    return complete;
  }

  async function getJwks(
    jwksUri: string,
    forceRefresh = false,
  ): Promise<JwkEntry[]> {
    const cached = jwksCache.get(jwksUri);
    if (!forceRefresh && cached && cached.expiresAt > now()) return cached.keys;
    const response = await fetchImpl(jwksUri, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch JWKS (${String(response.status)})`);
    }
    const body = (await response.json()) as { keys?: unknown };
    const keys = Array.isArray(body.keys) ? (body.keys as JwkEntry[]) : [];
    jwksCache.set(jwksUri, { keys, expiresAt: now() + DISCOVERY_TTL_MS });
    return keys;
  }

  async function verifyIdToken(
    idToken: string,
    config: OidcProviderConfig,
    discovery: DiscoveryDoc,
    expectedNonce: string,
  ): Promise<Record<string, unknown>> {
    const segments = idToken.split(".");
    if (segments.length !== 3) throw new Error("Malformed OIDC ID token");
    const [headerB64, payloadB64, sigB64] = segments;
    if (!headerB64 || !payloadB64 || !sigB64) {
      throw new Error("Malformed OIDC ID token");
    }
    const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(
      base64UrlDecode(payloadB64).toString("utf8"),
    ) as Record<string, unknown>;

    const verifySpec = header.alg ? mapVerifyAlg(header.alg) : null;
    if (!verifySpec) {
      throw new Error(
        `Unsupported OIDC ID token algorithm: ${String(header.alg)}`,
      );
    }

    const signedData = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const signature = base64UrlDecode(sigB64);

    let keys = await getJwks(discovery.jwks_uri, false);
    const findCandidates = (list: JwkEntry[]) =>
      list.filter(
        (k) =>
          (!k.use || k.use === "sig") &&
          (!header.kid || !k.kid || k.kid === header.kid),
      );
    let candidates = findCandidates(keys);
    if (candidates.length === 0) {
      keys = await getJwks(discovery.jwks_uri, true);
      candidates = findCandidates(keys);
    }

    let verified = false;
    for (const jwk of candidates) {
      try {
        const keyObject = createPublicKey({ key: jwk, format: "jwk" });
        const ok = verifySpec.dsaEncoding
          ? verify(
              verifySpec.algorithm,
              signedData,
              { key: keyObject, dsaEncoding: verifySpec.dsaEncoding },
              signature,
            )
          : verify(verifySpec.algorithm, signedData, keyObject, signature);
        if (ok) {
          verified = true;
          break;
        }
      } catch {
        // Try next candidate key.
      }
    }
    if (!verified) throw new Error("Invalid OIDC ID token signature");

    const normalizeIss = (v: string) => v.replace(/(?<!\/)\/+$/u, "");
    if (
      typeof payload.iss !== "string" ||
      normalizeIss(payload.iss) !== normalizeIss(discovery.issuer)
    ) {
      throw new Error("OIDC ID token issuer mismatch");
    }

    const aud = payload.aud;
    const audOk =
      aud === config.clientId ||
      (Array.isArray(aud) && aud.includes(config.clientId));
    if (!audOk) throw new Error("OIDC ID token audience mismatch");

    const nowSec = Math.floor(now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= nowSec - 60) {
      throw new Error("OIDC ID token has expired");
    }
    if (payload.nonce !== expectedNonce) {
      throw new Error("OIDC ID token nonce mismatch");
    }

    return payload;
  }

  function mapIdentity(
    config: OidcProviderConfig,
    claims: Record<string, unknown>,
  ): OidcAuthIdentity {
    const idClaim = config.claims?.id ?? "preferred_username";
    const nameClaim = config.claims?.name ?? "name";
    const emailClaim = config.claims?.email ?? "email";
    const groupsClaim = config.claims?.groups ?? "groups";

    const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
    if (!subject) {
      throw new Error('OIDC claims missing required "sub" claim');
    }
    const username =
      typeof claims[idClaim] === "string" && claims[idClaim].trim()
        ? claims[idClaim].trim()
        : undefined;
    const name =
      (typeof claims[nameClaim] === "string" && claims[nameClaim].trim()) ||
      username ||
      subject;
    const email =
      typeof claims[emailClaim] === "string" && claims[emailClaim].trim()
        ? claims[emailClaim].trim()
        : undefined;
    const rawGroups = claims[groupsClaim];
    const groups = new Set<string>();
    if (Array.isArray(rawGroups)) {
      for (const entry of rawGroups) {
        if (typeof entry !== "string") continue;
        const trimmed = entry.trim();
        if (!trimmed) continue;
        groups.add(oidcGroupId(config.id, trimmed));
        const mapped = config.groupMapping?.[trimmed]?.trim();
        if (mapped) groups.add(mapped);
      }
    }
    return {
      provider: config.id,
      subject,
      ...(username ? { username } : {}),
      name,
      ...(email ? { email } : {}),
      ...(email &&
      claims.email_verified === true &&
      typeof claims.email === "string" &&
      claims.email.trim() === email
        ? { emailVerified: true }
        : {}),
      groups: [...groups],
    };
  }

  function clearStateCookie(secure?: boolean): string {
    const parts = [
      `${OIDC_STATE_COOKIE_NAME}=`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
    ];
    if (secure) parts.push("Secure");
    return parts.join("; ");
  }

  return {
    listProviders() {
      return [...providers.values()].map((p) => ({
        id: p.id,
        name: p.name ?? p.id,
      }));
    },

    hasProvider(id) {
      return providers.has(id);
    },

    async startLogin({
      providerId,
      redirectUri,
      returnTo,
      linkUserId,
      reauthUserId,
      inviteSecret,
      secureCookie,
    }) {
      const config = providers.get(providerId);
      if (!config) throw new Error(`Unknown OIDC provider "${providerId}"`);
      const discovery = await getDiscovery(config);
      const state = randomSecurityToken();
      const nonce = randomSecurityToken();
      const codeVerifier = randomSecurityToken();
      const safeReturnTo = safeSameOriginUrl(returnTo) ?? "/";
      const pendingState: SignedPendingState = {
        providerId,
        state,
        nonce,
        codeVerifier,
        redirectUri,
        returnTo: safeReturnTo,
        ...(linkUserId ? { linkUserId } : {}),
        ...(reauthUserId ? { reauthUserId } : {}),
        ...(inviteSecret ? { inviteSecret } : {}),
        expiresAt: now() + STATE_TTL_MS,
      };
      const signedCookie = signer.signJson(
        OIDC_STATE_COOKIE_NAME,
        pendingState,
      );

      const scopes = config.scopes ?? ["openid", "profile", "email", "groups"];
      const url = new URL(discovery.authorization_endpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", scopes.join(" "));
      url.searchParams.set("state", state);
      url.searchParams.set("nonce", nonce);
      url.searchParams.set("code_challenge", pkceChallenge(codeVerifier));
      url.searchParams.set("code_challenge_method", "S256");
      if (reauthUserId || linkUserId) {
        url.searchParams.set("prompt", "login");
        url.searchParams.set("max_age", "0");
      }

      const cookieParts = [
        `${OIDC_STATE_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${String(Math.floor(STATE_TTL_MS / 1000))}`,
      ];
      if (secureCookie) cookieParts.push("Secure");
      return {
        authorizationUrl: url.href,
        stateCookie: cookieParts.join("; "),
      };
    },

    async handleCallback({ code, state, cookieHeader, secureCookie }) {
      const rawCookie = parseCookieValue(cookieHeader, OIDC_STATE_COOKIE_NAME);
      const entry = rawCookie
        ? signer.verifyJson<SignedPendingState>(
            OIDC_STATE_COOKIE_NAME,
            rawCookie,
          )
        : undefined;
      if (
        !entry ||
        typeof entry.state !== "string" ||
        typeof entry.expiresAt !== "number" ||
        entry.expiresAt <= now() ||
        entry.state.length !== state.length ||
        !timingSafeEqual(Buffer.from(entry.state), Buffer.from(state))
      ) {
        throw new Error("Invalid or expired OIDC login state");
      }
      const config = providers.get(entry.providerId);
      if (!config) {
        throw new Error(`Unknown OIDC provider "${entry.providerId}"`);
      }
      const discovery = await getDiscovery(config);
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: entry.redirectUri,
        client_id: config.clientId,
        code_verifier: entry.codeVerifier,
      });
      const headers: Record<string, string> = {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      };
      if (config.clientSecret) {
        const basic = Buffer.from(
          `${config.clientId}:${config.clientSecret}`,
        ).toString("base64");
        headers.Authorization = `Basic ${basic}`;
      }
      const tokenResponse = await fetchImpl(discovery.token_endpoint, {
        method: "POST",
        headers,
        body: body.toString(),
      });
      if (!tokenResponse.ok) {
        throw new Error(
          `OIDC token exchange failed (${String(tokenResponse.status)})`,
        );
      }
      const tokenBody = (await tokenResponse.json()) as {
        id_token?: string;
        access_token?: string;
      };
      if (!tokenBody.id_token) {
        throw new Error("OIDC token response did not include id_token");
      }
      const idClaims = await verifyIdToken(
        tokenBody.id_token,
        config,
        discovery,
        entry.nonce,
      );
      let mergedClaims: Record<string, unknown> = { ...idClaims };
      const groupsClaim = config.claims?.groups ?? "groups";
      const idClaim = config.claims?.id ?? "preferred_username";
      const needsUserinfo =
        discovery.userinfo_endpoint &&
        tokenBody.access_token &&
        (mergedClaims[groupsClaim] === undefined ||
          mergedClaims[idClaim] === undefined);
      if (needsUserinfo && discovery.userinfo_endpoint) {
        try {
          const uiResponse = await fetchImpl(discovery.userinfo_endpoint, {
            headers: {
              Authorization: `Bearer ${tokenBody.access_token ?? ""}`,
              Accept: "application/json",
            },
          });
          if (uiResponse.ok) {
            const uiClaims = (await uiResponse.json()) as Record<
              string,
              unknown
            >;
            // OIDC Core §5.3.4: UserInfo sub MUST match the verified ID token sub.
            if (
              typeof uiClaims.sub === "string" &&
              uiClaims.sub === mergedClaims.sub
            ) {
              mergedClaims = { ...uiClaims, ...mergedClaims };
              if (
                mergedClaims[groupsClaim] === undefined &&
                uiClaims[groupsClaim] !== undefined
              ) {
                mergedClaims[groupsClaim] = uiClaims[groupsClaim];
              }
            }
          }
        } catch {
          // Proceed with ID token claims if userinfo is unreachable.
        }
      }
      const identity = mapIdentity(config, mergedClaims);
      return {
        identity,
        providerId: config.id,
        returnTo: safeSameOriginUrl(entry.returnTo) ?? "/",
        ...(entry.linkUserId ? { linkUserId: entry.linkUserId } : {}),
        ...(entry.reauthUserId ? { reauthUserId: entry.reauthUserId } : {}),
        ...(entry.inviteSecret ? { inviteSecret: entry.inviteSecret } : {}),
        clearStateCookie: clearStateCookie(secureCookie),
      };
    },
  };
}
