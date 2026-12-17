import {
  ApiErrorSchema,
  AuthConfigResponseSchema,
  AuthSuccessResponseSchema,
  HealthResponseSchema,
  LogoutResponseSchema,
  MeResponseSchema,
  type AuthConfigResponse,
  type AuthSuccessResponse,
  type HealthResponse,
  type MeResponse,
} from "@trello-hipaa/shared";

/**
 * Same-origin API client. The browser never calls a third-party origin.
 * Responses are validated against the shared Zod contracts.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
}

type Parser<T> = { parse: (value: unknown) => T };

async function requestJson<T>(
  path: string,
  schema: Parser<T>,
  options: RequestOptions = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: hasBody
      ? { accept: "application/json", "content-type": "application/json" }
      : { accept: "application/json" },
    credentials: "same-origin",
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(json);
    throw new ApiError(res.status, parsed.success ? parsed.data.error : "request_failed");
  }

  return schema.parse(json);
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson("/api/health", HealthResponseSchema);
}

export function fetchAuthConfig(): Promise<AuthConfigResponse> {
  return requestJson("/api/auth/config", AuthConfigResponseSchema);
}

/** Returns null when unauthenticated rather than throwing. */
export async function fetchMe(): Promise<MeResponse | null> {
  try {
    return await requestJson("/api/auth/me", MeResponseSchema);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export function login(email: string, password: string): Promise<AuthSuccessResponse> {
  return requestJson("/api/auth/login", AuthSuccessResponseSchema, {
    method: "POST",
    body: { email, password },
  });
}

export function register(
  email: string,
  password: string,
  name?: string,
): Promise<AuthSuccessResponse> {
  return requestJson("/api/auth/register", AuthSuccessResponseSchema, {
    method: "POST",
    body: name ? { email, password, name } : { email, password },
  });
}

export function logout(): Promise<{ ok: true }> {
  return requestJson("/api/auth/logout", LogoutResponseSchema, { method: "POST" });
}
