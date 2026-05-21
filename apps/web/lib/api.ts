/**
 * Typed fetch client for the Trade Way CRM API.
 *
 * Reads the access token from `localStorage` (set at login) and attaches it
 * as a Bearer header. The tenant code is sent as `X-Tenant` for endpoints
 * that need a tenant scope before the JWT claim is available — for the
 * authenticated admin surface in C13 the JWT's `tid` claim drives the
 * tenant context, so the header is only used at the login boundary.
 *
 * Errors are normalised to a single `ApiError` shape carrying the HTTP
 * status, the backend's stable error code (when present), and a
 * human-readable message — admin screens display the message and branch
 * on the code.
 */

import { API_BASE_URL, API_VERSION_PREFIX } from './api-base';
import {
  clearAuth,
  getAccessToken,
  getRefreshToken,
  getTenantCode,
  setAccessToken,
  setRefreshToken,
} from './auth';
import type {
  AdminUser,
  AgentCapacityRow,
  AttemptHistoryResult,
  Captain,
  CaptainDocument,
  CaptainStatus,
  CaptainTripRow,
  Company,
  ConversationStatus,
  Country,
  DistributionRuleRow,
  DistributionStrategyName,
  Lead,
  LeadActivity,
  LeadActivityType,
  LeadRoutingLogRow,
  LeadSource,
  LeadStageCode,
  LostReason,
  LoginResponse,
  MeUser,
  PaginatedResult,
  PipelineStage,
  RecordTripResult,
  RefreshResponse,
  CapabilityCatalogueEntry,
  FieldCatalogueEntry,
  RoleDetail,
  RoleFieldPermissionRow,
  LeadReviewReason,
  LeadReviewResolution,
  LeadReviewRow,
  LeadReviewsListResponse,
  NeedsAttentionResponse,
  EscalationRulesConfig,
  PartnerSourceRow,
  PartnerSourcesListResponse,
  CreatePartnerSourceInput,
  UpdatePartnerSourceInput,
  PartnerConnectionTestResult,
  PartnerSnapshotRow,
  PartnerSnapshotsListResponse,
  PartnerSnapshotRecordsResponse,
  PartnerSyncRunResult,
  PartnerVerificationResult,
  PartnerMergeRequest,
  PartnerMergeResult,
  PartnerAttachEvidenceRequest,
  PartnerAttachEvidenceResult,
  LeadEvidenceRow,
  ReconciliationCategory,
  ReconciliationResult,
  ReconciliationOpenReviewInput,
  ReconciliationOpenReviewResult,
  MilestoneConfigRow,
  MilestoneConfigsListResponse,
  CreateMilestoneConfigInput,
  UpdateMilestoneConfigInput,
  LeadMilestoneProgressResult,
  PartnerMappingRow,
  CreatePartnerMappingInput,
  UpdatePartnerMappingInput,
  PartnerMappingReadiness,
  RoleChangePreviewResult,
  RoleDependencyAnalysis,
  RolePreviewResult,
  RoleScopeRow,
  RoleSummary,
  RoleTemplateDetail,
  RoleTemplatePreviewResult,
  RoleTemplateSummary,
  RoleVersionDetail,
  RoleVersionListResult,
  RotationHistoryResponse,
  RotationOutcome,
  HandoverMode,
  SetStageStatusResponse,
  StageStatusesResponse,
  SlaStatus,
  BonusAccrual,
  BonusAccrualStatus,
  BonusRule,
  BonusType,
  Competition,
  CompetitionMetric,
  CompetitionStatus,
  FollowUpActionType,
  FollowUpSummary,
  LeadFollowUp,
  MetaFieldMappingAny,
  MetaGraphForm,
  MetaGraphFormQuestion,
  MetaGraphPage,
  MetaLeadSource,
  MetaOAuthConnectionSummary,
  Pipeline,
  PipelineStageRow,
  PipelineStageStatus,
  SendConversationMessageResult,
  TenantSettingsRow,
  UserScopeAssignments,
  UserScopeAssignmentsBulkResponse,
  UserScopeCountsResponse,
  WhatsAppAccount,
  WhatsAppTemplateRow,
  Team,
  Contact,
  WhatsAppConversationReview,
  ReviewListResult,
  ReviewResolution,
  UserStatus,
  WhatsAppConversation,
  WhatsAppMessage,
  LeadTransitionRequestRow,
} from './api-types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly raw?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Override the Bearer token (used by the login flow itself). */
  bearerToken?: string | null;
  /** Send the tenant code as `X-Tenant`. Defaults to whatever auth.ts has. */
  tenantCode?: string | null;
  /**
   * P2-10 — internal flag. When `true`, the 401-refresh interceptor
   * skips its retry path and just throws so we don't recurse forever
   * (a refreshed token still hitting 401 means the underlying
   * authorisation is broken, not the token).
   */
  _isRetry?: boolean;
}

function buildUrl(path: string, query: ApiFetchOptions['query']): string {
  const url = new URL(`${API_BASE_URL}${API_VERSION_PREFIX}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

/**
 * P2-10 — single-flight refresh promise.
 *
 * Multiple in-flight 401s share the same refresh round-trip so we
 * don't run N parallel `/auth/refresh` calls and burn N refresh
 * tokens (the server's reuse-detection would then revoke the entire
 * session chain on the second call). Cleared once the refresh
 * settles, regardless of outcome.
 */
let inFlightRefresh: Promise<string | null> | null = null;

/**
 * Try once to rotate the refresh token. Returns the new access
 * token on success, or null on failure (in which case
 * `clearAuth()` has already been called by `apiFetch`'s caller).
 *
 * The fetch here is intentionally low-level (raw `fetch`, no
 * `apiFetch` recursion): a refresh-token call going through
 * apiFetch would pass through the same 401-retry logic and could
 * loop forever.
 */
async function refreshTokensOnce(): Promise<string | null> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return null;
  let res: Response;
  try {
    res = await fetch(buildUrl('/auth/refresh', undefined), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refreshToken }),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const parsed = (await res.json().catch(() => null)) as RefreshResponse | null;
  if (
    !parsed ||
    typeof parsed.accessToken !== 'string' ||
    typeof parsed.refreshToken !== 'string'
  ) {
    return null;
  }
  setAccessToken(parsed.accessToken);
  setRefreshToken(parsed.refreshToken);
  return parsed.accessToken;
}

/**
 * Coalesces concurrent refresh attempts to a single in-flight
 * promise. Every caller awaits the same outcome.
 */
function refreshTokensSingleFlight(): Promise<string | null> {
  if (inFlightRefresh) return inFlightRefresh;
  inFlightRefresh = refreshTokensOnce().finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
}

/**
 * P2-10 — when refresh fails (or there's no refresh token), wipe
 * the cached identity and bounce the operator to /login. We do
 * this from the API client so a stale tab automatically heals
 * itself instead of presenting cryptic 401 toasts.
 */
function forceLogout(): void {
  clearAuth();
  if (typeof window !== 'undefined') {
    const here = window.location.pathname + window.location.search;
    // Avoid bouncing infinitely if we're already on /login.
    if (!window.location.pathname.startsWith('/login')) {
      const next = encodeURIComponent(here);
      window.location.assign(`/login?next=${next}`);
    }
  }
}

async function apiFetch<T>(path: string, opts: ApiFetchOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const token = opts.bearerToken === undefined ? getAccessToken() : opts.bearerToken;
  if (token) headers['Authorization'] = `Bearer ${token}`;
  // X-Tenant is the dev fallback for unauthenticated paths. The server's
  // tenant context middleware (C27) prefers the JWT `tid` claim and only
  // honours the header in non-production. Sending it on authenticated
  // calls accomplishes nothing except triggering a CORS preflight that
  // fails unless the operator has explicitly added X-Tenant to the
  // server's allowedHeaders list — so we omit it whenever a Bearer
  // token is already present. Callers can still pass `tenantCode`
  // explicitly (e.g. login passes `null`); only the implicit
  // localStorage-driven path is gated.
  const explicitTenant = opts.tenantCode !== undefined;
  const tenantCode = explicitTenant ? opts.tenantCode : token ? null : getTenantCode();
  if (tenantCode) headers['X-Tenant'] = tenantCode;

  let body: BodyInit | undefined;
  if (opts.body !== undefined && opts.body !== null) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const res = await fetch(buildUrl(path, opts.query), {
    method: opts.method ?? 'GET',
    headers,
    body,
    credentials: 'omit',
    cache: 'no-store',
  });

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    // P2-10 — auto-refresh on 401 for authenticated requests.
    //
    // Conditions that must ALL hold:
    //   - status is 401,
    //   - the original call carried a Bearer token (so it WAS
    //     authenticated; a 401 from a public endpoint isn't a
    //     token-expiry signal),
    //   - this isn't already a retry (`_isRetry` guard prevents
    //     infinite loops),
    //   - we're not calling /auth/login or /auth/refresh ourselves
    //     (those use bearerToken: null and bypass anyway, but
    //     belt-and-braces).
    //
    // On success: re-issue the request once with the fresh token.
    // On failure: clear local auth and redirect to /login so the
    // user can sign in again.
    const isAuthEndpoint = path.startsWith('/auth/refresh') || path.startsWith('/auth/login');
    if (res.status === 401 && token && !opts._isRetry && !isAuthEndpoint) {
      const newToken = await refreshTokensSingleFlight();
      if (newToken) {
        return apiFetch<T>(path, { ...opts, _isRetry: true });
      }
      forceLogout();
    }

    const obj = parsed as Record<string, unknown> | null;
    // Nest's exception filter typically wraps error payloads as
    // { statusCode, message: <inner>, error }. The inner message we attach
    // in our services is { code, message }.
    const inner = (obj && (obj['message'] as Record<string, unknown> | string)) ??
      obj ?? { message: text };
    let code: string | null = null;
    let message: string = res.statusText;
    if (typeof inner === 'string') {
      message = inner;
    } else if (inner && typeof inner === 'object') {
      const i = inner as Record<string, unknown>;
      if (typeof i['code'] === 'string') code = i['code'] as string;
      if (typeof i['message'] === 'string') message = i['message'] as string;
      else if (Array.isArray(i['message']) && i['message'].length > 0) {
        message = String(i['message'][0]);
      }
    }
    throw new ApiError(res.status, code, message, parsed);
  }

  return parsed as T;
}

// ───────────────────────────────────────────────────────────────────────
// Auth
// ───────────────────────────────────────────────────────────────────────

export const authApi = {
  login(input: { email: string; password: string; tenantCode: string }): Promise<LoginResponse> {
    return apiFetch<LoginResponse>('/auth/login', {
      method: 'POST',
      body: input,
      bearerToken: null,
      tenantCode: null,
    });
  },
  /**
   * P2-10 — explicit rotate-the-tokens endpoint. The transparent
   * 401-retry path inside `apiFetch` is what most callers rely on;
   * this is exposed for tests and for any future "refresh before
   * the access token expires" pre-emptive flow.
   */
  refresh(refreshToken: string): Promise<RefreshResponse> {
    return apiFetch<RefreshResponse>('/auth/refresh', {
      method: 'POST',
      body: { refreshToken },
      bearerToken: null,
      tenantCode: null,
    });
  },
  me(): Promise<MeUser> {
    return apiFetch<MeUser>('/auth/me');
  },
};

// ───────────────────────────────────────────────────────────────────────
// Org — companies / countries / teams / users (admin)
// ───────────────────────────────────────────────────────────────────────

export const companiesApi = {
  list: (): Promise<Company[]> => apiFetch<Company[]>('/companies'),
  get: (id: string): Promise<Company> => apiFetch<Company>(`/companies/${id}`),
  create: (input: { code: string; name: string; isActive?: boolean }): Promise<Company> =>
    apiFetch<Company>('/companies', { method: 'POST', body: input }),
  update: (
    id: string,
    input: { code?: string; name?: string; isActive?: boolean },
  ): Promise<Company> => apiFetch<Company>(`/companies/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/companies/${id}`, { method: 'DELETE' }),
};

export const countriesApi = {
  list: (companyId?: string): Promise<Country[]> =>
    apiFetch<Country[]>('/countries', { query: { companyId } }),
  get: (id: string): Promise<Country> => apiFetch<Country>(`/countries/${id}`),
  create: (input: {
    companyId: string;
    code: string;
    name: string;
    isActive?: boolean;
  }): Promise<Country> => apiFetch<Country>('/countries', { method: 'POST', body: input }),
  update: (
    id: string,
    input: { code?: string; name?: string; isActive?: boolean },
  ): Promise<Country> => apiFetch<Country>(`/countries/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/countries/${id}`, { method: 'DELETE' }),
};

export const teamsApi = {
  list: (countryId?: string): Promise<Team[]> =>
    apiFetch<Team[]>('/teams', { query: { countryId } }),
  get: (id: string): Promise<Team> => apiFetch<Team>(`/teams/${id}`),
  create: (input: { countryId: string; name: string; isActive?: boolean }): Promise<Team> =>
    apiFetch<Team>('/teams', { method: 'POST', body: input }),
  update: (id: string, input: { name?: string; isActive?: boolean }): Promise<Team> =>
    apiFetch<Team>(`/teams/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/teams/${id}`, { method: 'DELETE' }),
};

export const usersApi = {
  list: (
    query: {
      teamId?: string;
      roleId?: string;
      status?: UserStatus;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedResult<AdminUser>> =>
    apiFetch<PaginatedResult<AdminUser>>('/users', { query }),
  get: (id: string): Promise<AdminUser> => apiFetch<AdminUser>(`/users/${id}`),
  create: (input: {
    email: string;
    name: string;
    password: string;
    roleId: string;
    teamId?: string | null;
    phone?: string;
    language?: 'ar' | 'en';
    status?: UserStatus;
  }): Promise<AdminUser> => apiFetch<AdminUser>('/users', { method: 'POST', body: input }),
  update: (
    id: string,
    input: {
      name?: string;
      roleId?: string;
      teamId?: string | null;
      phone?: string | null;
      language?: 'ar' | 'en';
      status?: UserStatus;
      /** Sprint 15 (D15) — null clears, string sets, undefined keeps. */
      avatarUrl?: string | null;
    },
  ): Promise<AdminUser> => apiFetch<AdminUser>(`/users/${id}`, { method: 'PATCH', body: input }),
  enable: (id: string): Promise<AdminUser> =>
    apiFetch<AdminUser>(`/users/${id}/enable`, { method: 'POST' }),
  disable: (id: string): Promise<AdminUser> =>
    apiFetch<AdminUser>(`/users/${id}/disable`, { method: 'POST' }),
  setRole: (id: string, roleId: string): Promise<AdminUser> =>
    apiFetch<AdminUser>(`/users/${id}/role`, { method: 'PATCH', body: { roleId } }),
  setTeam: (id: string, teamId: string | null): Promise<AdminUser> =>
    apiFetch<AdminUser>(`/users/${id}/team`, { method: 'PATCH', body: { teamId } }),
  setStatus: (id: string, status: UserStatus): Promise<AdminUser> =>
    apiFetch<AdminUser>(`/users/${id}/status`, { method: 'PATCH', body: { status } }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/users/${id}`, { method: 'DELETE' }),
  /** Phase C — C9: read the user's company / country bindings. */
  listScopeAssignments: (id: string): Promise<UserScopeAssignments> =>
    apiFetch<UserScopeAssignments>(`/users/${id}/scope-assignments`),
  /** Phase C — C9: replace the full set of company / country bindings. */
  putScopeAssignments: (
    id: string,
    body: { companyIds: string[]; countryIds: string[] },
  ): Promise<UserScopeAssignments> =>
    apiFetch<UserScopeAssignments>(`/users/${id}/scope-assignments`, {
      method: 'PUT',
      body,
    }),
  /**
   * Sprint 8 (D8) — bulk scope counts for the Organization KPI
   * and People-table scope chips. Omit `ids` to count everyone the
   * caller can see (RLS-scoped). Users with zero assignments are
   * still returned (`hasAnyScope=false`) so a UI can render
   * "Users without scope" without inferring missing rows. Caller-side
   * id cap of 200 mirrors the API.
   */
  listScopeCounts: (query: { ids?: readonly string[] } = {}): Promise<UserScopeCountsResponse> =>
    apiFetch<UserScopeCountsResponse>('/users/scope-counts', {
      query: query.ids && query.ids.length > 0 ? { ids: query.ids.join(',') } : {},
    }),
  /**
   * Sprint 8 (D8) — bulk scope assignments for a known user-id list
   * (max 200). Returns one entry per user, with company + country
   * arrays in the same shape as `listScopeAssignments`. Used by the
   * Organization People table to render a scope chip without N
   * per-user round-trips.
   */
  listScopeAssignmentsBulk: (query: {
    ids: readonly string[];
  }): Promise<UserScopeAssignmentsBulkResponse> =>
    apiFetch<UserScopeAssignmentsBulkResponse>('/users/scope-assignments', {
      query: { ids: query.ids.join(',') },
    }),
};

// ───────────────────────────────────────────────────────────────────────
// RBAC — read-only roles list (C14)
// ───────────────────────────────────────────────────────────────────────

export const rolesApi = {
  list: (): Promise<RoleSummary[]> => apiFetch<RoleSummary[]>('/rbac/roles'),
  /** Phase C — C8: full payload for the role builder UI. */
  get: (id: string): Promise<RoleDetail> => apiFetch<RoleDetail>(`/rbac/roles/${id}`),
  listCapabilities: (): Promise<CapabilityCatalogueEntry[]> =>
    apiFetch<CapabilityCatalogueEntry[]>('/rbac/capabilities'),
  listFieldCatalogue: (): Promise<FieldCatalogueEntry[]> =>
    apiFetch<FieldCatalogueEntry[]>('/rbac/field-catalogue'),
  create: (input: {
    code: string;
    nameEn: string;
    nameAr: string;
    level: number;
    description?: string | null;
    capabilities?: string[];
    scopes?: RoleScopeRow[];
    fieldPermissions?: RoleFieldPermissionRow[];
  }): Promise<RoleDetail> => apiFetch<RoleDetail>('/rbac/roles', { method: 'POST', body: input }),
  update: (
    id: string,
    input: {
      nameEn?: string;
      nameAr?: string;
      level?: number;
      description?: string | null;
      capabilities?: string[];
      /**
       * Phase D5 — D5.14: typed-confirmation phrase. Required
       * when the capability diff would trigger a critical
       * lockout warning (self-lockout / last-keeper). The
       * exact phrase ships back through the
       * `role.dependency.confirmation_required` 400 response
       * so the client can render the typed-confirmation modal.
       */
      confirmation?: string;
    },
  ): Promise<RoleDetail> =>
    apiFetch<RoleDetail>(`/rbac/roles/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/rbac/roles/${id}`, { method: 'DELETE' }),
  duplicate: (
    id: string,
    input: { code: string; nameEn: string; nameAr: string; description?: string | null },
  ): Promise<RoleDetail> =>
    apiFetch<RoleDetail>(`/rbac/roles/${id}/duplicate`, { method: 'POST', body: input }),
  putScopes: (id: string, scopes: RoleScopeRow[]): Promise<RoleScopeRow[]> =>
    apiFetch<RoleScopeRow[]>(`/rbac/roles/${id}/scopes`, {
      method: 'PUT',
      body: { scopes },
    }),
  putFieldPermissions: (
    id: string,
    permissions: RoleFieldPermissionRow[],
  ): Promise<RoleFieldPermissionRow[]> =>
    apiFetch<RoleFieldPermissionRow[]>(`/rbac/roles/${id}/field-permissions`, {
      method: 'PUT',
      body: { permissions },
    }),
  /**
   * Phase D5 — D5.10: role permission preview. Read-only debugger
   * that returns the effective permission shape of a tenant role.
   * Backed by `permission.preview` capability + the in-service
   * super-admin sandwich. NOT impersonation — no session is
   * generated, no row data flows through.
   */
  preview: (id: string): Promise<RolePreviewResult> =>
    apiFetch<RolePreviewResult>(`/rbac/roles/${id}/preview`),
  /**
   * Phase D5 — D5.14: dependency / lockout / high-risk analysis
   * for a proposed capability set on this role. Read-only —
   * NEVER writes capabilities. Drives the inline hints +
   * grouped warnings + typed-confirmation modal in the role
   * editor's capability matrix tab.
   */
  dependencyCheck: (id: string, capabilities: string[]): Promise<RoleDependencyAnalysis> =>
    apiFetch<RoleDependencyAnalysis>(`/rbac/roles/${id}/dependency-check`, {
      method: 'POST',
      body: { capabilities },
    }),
  /**
   * Phase D5 — D5.15-A: structural change-set preview. Returns a
   * read-only diff plus the D5.14 dependency analysis. Drives
   * the "Review changes" modal in the role editor's capabilities
   * tab. Any subset of `{ capabilities, scopes, fieldPermissions }`
   * is accepted; omitted axes are treated as unchanged.
   */
  changePreview: (
    id: string,
    input: {
      capabilities?: readonly string[];
      scopes?: readonly RoleScopeRow[];
      fieldPermissions?: readonly RoleFieldPermissionRow[];
    },
  ): Promise<RoleChangePreviewResult> =>
    apiFetch<RoleChangePreviewResult>(`/rbac/roles/${id}/change-preview`, {
      method: 'POST',
      body: input,
    }),
  /**
   * Phase D5 — D5.15-B: paginated role version history. Latest
   * first; structural metadata only.
   */
  listVersions: (id: string): Promise<RoleVersionListResult> =>
    apiFetch<RoleVersionListResult>(`/rbac/roles/${id}/versions`),
  getVersion: (id: string, versionId: string): Promise<RoleVersionDetail> =>
    apiFetch<RoleVersionDetail>(`/rbac/roles/${id}/versions/${versionId}`),
  /**
   * Phase D5 — D5.15-B: typed-confirm revert. Routes through the
   * same D5.14 dependency-check + D5.15-A change-preview chain
   * the regular role builder uses, so the revert can never
   * bypass the lockout safety guard.
   */
  revertVersion: (
    id: string,
    versionId: string,
    input: { confirmation?: string; reason?: string } = {},
  ): Promise<RoleVersionDetail> =>
    apiFetch<RoleVersionDetail>(`/rbac/roles/${id}/versions/${versionId}/revert`, {
      method: 'POST',
      body: input,
    }),
  /**
   * Phase D5 — D5.16: curated role templates. Drives the
   * "Create from template" flow on /admin/roles. Templates are a
   * read-only registry shipped with the product; tenant-specific
   * templates are not in scope today.
   */
  listTemplates: (): Promise<{ templates: readonly RoleTemplateSummary[] }> =>
    apiFetch<{ templates: readonly RoleTemplateSummary[] }>('/rbac/role-templates'),
  getTemplate: (code: string): Promise<RoleTemplateDetail> =>
    apiFetch<RoleTemplateDetail>(`/rbac/role-templates/${code}`),
  previewTemplate: (code: string): Promise<RoleTemplatePreviewResult> =>
    apiFetch<RoleTemplatePreviewResult>(`/rbac/role-templates/${code}/preview`, {
      method: 'POST',
      body: {},
    }),
  createFromTemplate: (input: {
    templateCode: string;
    code: string;
    nameEn: string;
    nameAr: string;
    descriptionEn?: string | null;
    descriptionAr?: string | null;
    confirmation?: string;
  }): Promise<RoleDetail> =>
    apiFetch<RoleDetail>('/rbac/roles/from-template', {
      method: 'POST',
      body: input,
    }),
};

// ───────────────────────────────────────────────────────────────────────
// CRM — pipeline stages + leads + activities
// ───────────────────────────────────────────────────────────────────────

export const pipelineApi = {
  listStages: (): Promise<PipelineStage[]> => apiFetch<PipelineStage[]>('/pipeline/stages'),
};

// ───────────────────────────────────────────────────────────────────────
// Pipeline Builder (P2-07) — admin CRUD over pipelines + their stages.
// ───────────────────────────────────────────────────────────────────────

export interface CreatePipelineInput {
  name: string;
  companyId?: string | null;
  countryId?: string | null;
  isActive?: boolean;
}
export interface CreatePipelineStageInput {
  code: string;
  name: string;
  order?: number;
  isTerminal?: boolean;
  /**
   * Phase A — A6: classifies a terminal stage as 'won' or 'lost'.
   * Only valid when `isTerminal` is true; the server rejects
   * otherwise with `pipeline.stage.terminal_kind_requires_terminal`.
   */
  terminalKind?: 'won' | 'lost' | null;
}

export const pipelinesApi = {
  list: (): Promise<Pipeline[]> => apiFetch<Pipeline[]>('/pipelines'),
  get: (id: string): Promise<Pipeline> => apiFetch<Pipeline>(`/pipelines/${id}`),
  /**
   * Phase 1B — resolve the right pipeline for a (company, country)
   * scope and return its stages in one round-trip. Used by the
   * create-lead form, lead detail dropdown, and (later) Kanban.
   */
  resolve: (query: {
    companyId?: string;
    countryId?: string;
  }): Promise<{
    pipeline: {
      id: string;
      isDefault: boolean;
      companyId: string | null;
      countryId: string | null;
    };
    stages: PipelineStage[];
  }> =>
    apiFetch<{
      pipeline: {
        id: string;
        isDefault: boolean;
        companyId: string | null;
        countryId: string | null;
      };
      stages: PipelineStage[];
    }>('/pipelines/resolve', { query }),
  /**
   * Phase 1B — stages of a specific pipeline. For lead-detail
   * dropdowns + Kanban columns.
   */
  stagesOf: (id: string): Promise<PipelineStage[]> =>
    apiFetch<PipelineStage[]>(`/pipelines/${id}/stages`),
  create: (input: CreatePipelineInput): Promise<Pipeline> =>
    apiFetch<Pipeline>('/pipelines', { method: 'POST', body: input }),
  update: (id: string, input: { name?: string; isActive?: boolean }): Promise<Pipeline> =>
    apiFetch<Pipeline>(`/pipelines/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/pipelines/${id}`, { method: 'DELETE' }),

  addStage: (id: string, input: CreatePipelineStageInput): Promise<PipelineStageRow> =>
    apiFetch<PipelineStageRow>(`/pipelines/${id}/stages`, { method: 'POST', body: input }),
  updateStage: (
    id: string,
    stageId: string,
    input: {
      name?: string;
      isTerminal?: boolean;
      terminalKind?: 'won' | 'lost' | null;
      /** Sprint 22 — full replacement of the status catalogue. */
      allowedStatuses?: PipelineStageStatus[];
      requireStatusOnExit?: boolean;
      /** Sprint 22 — marks this stage as the Lead/Captain handoff boundary. */
      isCaptainStart?: boolean;
      /** Sprint 22 — explicit per-stage ownership override. */
      ownerKind?: 'lead' | 'operations' | null;
    },
  ): Promise<PipelineStageRow> =>
    apiFetch<PipelineStageRow>(`/pipelines/${id}/stages/${stageId}`, {
      method: 'PATCH',
      body: input,
    }),
  removeStage: (id: string, stageId: string): Promise<void> =>
    apiFetch<void>(`/pipelines/${id}/stages/${stageId}`, { method: 'DELETE' }),
  reorderStages: (id: string, stageIds: string[]): Promise<PipelineStageRow[]> =>
    apiFetch<PipelineStageRow[]>(`/pipelines/${id}/stages/reorder`, {
      method: 'POST',
      body: { stageIds },
    }),
};

export const leadsApi = {
  list: (
    query: {
      /**
       * Phase 1B — three stage-filter inputs (mutually exclusive in
       * practice; the server validates only one is sent):
       *   • `pipelineStageId` — exact stage row (preferred for Kanban).
       *   • `pipelineId`      — every lead currently in this pipeline.
       *   • `stageCode`       — legacy code-based filter, resolved
       *                          against the tenant default pipeline.
       *                          Kept for backward compatibility with
       *                          existing callers; new code should
       *                          prefer pipelineStageId.
       */
      pipelineStageId?: string;
      pipelineId?: string;
      stageCode?: LeadStageCode;
      /** Phase 1B — narrow by (company, country). */
      companyId?: string;
      countryId?: string;
      assignedToId?: string;
      q?: string;
      /** P3-03 — narrow by source / SLA / date / unassigned / overdue. */
      source?: LeadSource;
      slaStatus?: SlaStatus;
      /** ISO-8601 timestamp; web sends day-precision (`yyyy-mm-ddT00:00:00Z`). */
      createdFrom?: string;
      createdTo?: string;
      unassigned?: boolean;
      hasOverdueFollowup?: boolean;
      /** D2.6 — narrow to multi-attempt rows (attemptIndex >= 2). */
      returningOnly?: boolean;
      /**
       * Sprint 5.2 — narrow to leads whose current stage status
       * starts with the prefix (case-insensitive). Powers the
       * "No Answer" queue with `no_answer`; any future
       * status-category queue can reuse the same filter with
       * its own prefix.
       */
      currentStatusCodePrefix?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedResult<Lead>> => apiFetch<PaginatedResult<Lead>>('/leads', { query }),
  /**
   * Phase 1 — Kanban grouped query. One round-trip returns one
   * bucket per stage of `pipelineId`, each bucket carrying its
   * `totalCount` and the first `perStage` cards.
   */
  listByStage: (query: {
    pipelineId: string;
    companyId?: string;
    countryId?: string;
    assignedToId?: string;
    q?: string;
    source?: LeadSource;
    slaStatus?: SlaStatus;
    createdFrom?: string;
    createdTo?: string;
    unassigned?: boolean;
    hasOverdueFollowup?: boolean;
    perStage?: number;
  }): Promise<{
    pipelineId: string;
    perStage: number;
    stages: {
      stage: { id: string; code: string; name: string; order: number; isTerminal: boolean };
      totalCount: number;
      leads: Lead[];
    }[];
  }> =>
    apiFetch<{
      pipelineId: string;
      perStage: number;
      stages: {
        stage: { id: string; code: string; name: string; order: number; isTerminal: boolean };
        totalCount: number;
        leads: Lead[];
      }[];
    }>('/leads/by-stage', { query }),
  /** C37 — leads whose pending follow-up is past its dueAt. Defaults
   *  to the calling user; pass `mine: '0'` to broaden to all. */
  overdue: (query: { assignedToId?: string; mine?: '0' } = {}): Promise<Lead[]> =>
    apiFetch<Lead[]>('/leads/overdue', { query }),
  /** C37 — leads with a pending follow-up due today. */
  dueToday: (query: { assignedToId?: string; mine?: '0' } = {}): Promise<Lead[]> =>
    apiFetch<Lead[]>('/leads/due-today', { query }),
  get: (id: string): Promise<Lead> => apiFetch<Lead>(`/leads/${id}`),
  create: (input: {
    name: string;
    phone: string;
    email?: string;
    source?: LeadSource;
    /**
     * Phase 1B — initial-stage discriminator. Pass at most one:
     *   • `pipelineStageId` — explicit stage UUID (preferred).
     *   • `stageCode`       — resolved against the lead's pipeline.
     * Omitting both lets the server pick the entry-point stage of the
     * resolved pipeline.
     */
    stageCode?: LeadStageCode;
    pipelineStageId?: string;
    /**
     * Phase 1B — explicit (company × country) scope. Drives which
     * pipeline the new lead lands on.
     */
    companyId?: string;
    countryId?: string;
    /**
     * Phase A — A4: optional rich attribution. The server merges
     * `{ source: input.source }` into this payload so the persisted
     * `attribution.source` always matches the flat source.
     */
    attribution?: {
      subSource?: string;
      campaign?: { id?: string; name?: string };
      adSet?: { id?: string; name?: string };
      ad?: { id?: string; name?: string };
      utm?: {
        source?: string;
        medium?: string;
        campaign?: string;
        term?: string;
        content?: string;
      };
      referrer?: string;
      custom?: Record<string, unknown>;
    };
    assignedToId?: string;
  }): Promise<Lead> => apiFetch<Lead>('/leads', { method: 'POST', body: input }),
  update: (
    id: string,
    input: { name?: string; phone?: string; email?: string | null; source?: LeadSource },
  ): Promise<Lead> => apiFetch<Lead>(`/leads/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/leads/${id}`, { method: 'DELETE' }),
  assign: (id: string, assignedToId: string | null): Promise<Lead> =>
    apiFetch<Lead>(`/leads/${id}/assign`, { method: 'POST', body: { assignedToId } }),
  autoAssign: (id: string): Promise<Lead | null> =>
    apiFetch<Lead | null>(`/leads/${id}/auto-assign`, { method: 'POST' }),
  /**
   * Phase 1B — accepts either a stage UUID (preferred) or a stage
   * code. The server resolves the code against THIS lead's pipeline,
   * so the same code in two pipelines never cross-pollinates.
   */
  moveStage: (
    id: string,
    target: { pipelineStageId: string } | { stageCode: LeadStageCode },
  ): Promise<Lead> => apiFetch<Lead>(`/leads/${id}/stage`, { method: 'POST', body: target }),
  listActivities: (id: string): Promise<LeadActivity[]> =>
    apiFetch<LeadActivity[]>(`/leads/${id}/activities`),
  /**
   * Phase 1A — A8: routing decisions recorded for this lead, newest
   * first. Gated on `lead.read` server-side, so anyone with access to
   * the lead detail can see why it was routed where it was.
   */
  routingLog: (id: string): Promise<LeadRoutingLogRow[]> =>
    apiFetch<LeadRoutingLogRow[]>(`/leads/${id}/routing-log`),
  /**
   * Phase D2 — D2.5: list every attempt for the contact behind this
   * lead, scope-filtered. The response carries `outOfScopeCount` so
   * the UI can surface "N previous attempts are outside your access."
   * without leaking any of those attempts' fields.
   */
  attempts: (id: string): Promise<AttemptHistoryResult> =>
    apiFetch<AttemptHistoryResult>(`/leads/${id}/attempts`),
  /**
   * Phase D2 — D2.6: manual reactivation override. Server requires
   * `lead.reactivate`; the lead must be closed (won / lost / archived).
   * Returns the new attempt's id so the caller can redirect.
   */
  reactivate: (id: string): Promise<{ id: string; attemptIndex: number; previousLeadId: string }> =>
    apiFetch(`/leads/${id}/reactivate`, { method: 'POST' }),
  /**
   * Phase D3 — D3.3: stage-specific status surface.
   *
   * `getStageStatuses` reads `{ stage, currentStatus, allowedStatuses,
   * history }` for the lead's CURRENT stage. The `allowedStatuses`
   * carries `{ code, label, labelAr }` objects so the picker doesn't
   * have to retranslate; `[]` means the stage has no catalogue
   * configured and the picker shows the "no statuses configured"
   * hint.
   *
   * `setStageStatus` records a new status. Server validates
   * `status` against the stage's catalogue and rejects with
   * `lead.stage.status.invalid` on a mismatch.
   */
  getStageStatuses: (id: string): Promise<StageStatusesResponse> =>
    apiFetch<StageStatusesResponse>(`/leads/${id}/stage-statuses`),
  setStageStatus: (
    id: string,
    input: { status: string; notes?: string },
  ): Promise<SetStageStatusResponse> =>
    apiFetch<SetStageStatusResponse>(`/leads/${id}/stage-status`, {
      method: 'POST',
      body: input,
    }),
  /**
   * Phase D3 — D3.4: lead rotation surface.
   *
   * `rotate` writes a `LeadRotationLog` row + `LeadActivity` +
   * `lead.rotated` audit verb in one tx. Returns the outcome,
   * including how many follow-ups were cancelled (Clean Transfer
   * only).
   *
   * `getRotations` returns history with sensitive fields
   * (fromUser / toUser / actor / notes) stripped by the server
   * when the caller lacks `lead.write`. The `canSeeOwners` flag
   * lets the UI render neutral copy without second-guessing.
   */
  rotate: (
    id: string,
    input: { handoverMode: HandoverMode; toUserId?: string; reasonCode?: string; notes?: string },
  ): Promise<RotationOutcome> =>
    apiFetch<RotationOutcome>(`/leads/${id}/rotate`, { method: 'POST', body: input }),
  getRotations: (id: string): Promise<RotationHistoryResponse> =>
    apiFetch<RotationHistoryResponse>(`/leads/${id}/rotations`),
  addActivity: (
    id: string,
    input: {
      type: Extract<LeadActivityType, 'note' | 'call'>;
      body: string;
      /** D1.1 — optional provenance; defaults to 'lead'. */
      actionSource?: 'lead' | 'whatsapp' | 'system' | 'import';
    },
  ): Promise<LeadActivity> =>
    apiFetch<LeadActivity>(`/leads/${id}/activities`, { method: 'POST', body: input }),
  convert: (
    id: string,
    input: {
      hasIdCard?: boolean;
      hasLicense?: boolean;
      hasVehicleRegistration?: boolean;
      teamId?: string | null;
    } = {},
  ): Promise<Captain> =>
    apiFetch<Captain>(`/leads/${id}/convert`, {
      method: 'POST',
      body: input,
    }),
  /**
   * P3-05 — bulk actions. Each endpoint accepts up to 100 lead ids
   * per call and returns `{ updated, failed }`. The UI surfaces both
   * halves so a partial outcome (e.g. one lead deleted in another
   * tab during the batch) doesn't force a full retry.
   */
  bulkAssign: (input: {
    leadIds: readonly string[];
    assignedToId: string | null;
  }): Promise<{
    updated: string[];
    failed: { id: string; code: string; message: string }[];
  }> =>
    apiFetch('/leads/bulk-assign', {
      method: 'POST',
      body: { leadIds: input.leadIds, assignedToId: input.assignedToId },
    }),
  /**
   * Phase 1B — bulk move accepts either a stage UUID (resolved
   * across all leads in the batch — they must all be on the same
   * pipeline as the target stage) or a stage code (resolved
   * per-lead against each lead's pipeline; lets a single bulk move
   * land "contacted" on leads spread across pipelines that all
   * happen to define that code).
   */
  bulkStage: (
    input: { leadIds: readonly string[] } & (
      | { pipelineStageId: string; stageCode?: never }
      | { stageCode: LeadStageCode; pipelineStageId?: never }
    ),
  ): Promise<{
    updated: string[];
    failed: { id: string; code: string; message: string }[];
  }> =>
    apiFetch('/leads/bulk-stage', {
      method: 'POST',
      body:
        'pipelineStageId' in input
          ? { leadIds: input.leadIds, pipelineStageId: input.pipelineStageId }
          : { leadIds: input.leadIds, stageCode: input.stageCode },
    }),
  bulkDelete: (input: {
    leadIds: readonly string[];
  }): Promise<{
    updated: string[];
    failed: { id: string; code: string; message: string }[];
  }> => apiFetch('/leads/bulk-delete', { method: 'POST', body: { leadIds: input.leadIds } }),
  /** P2-06 — bulk CSV import. `csv` is the full file as text. */
  importCsv: (input: {
    csv: string;
    mapping: {
      name: string;
      phone: string;
      email?: string;
      // Phase A — A4: optional CSV columns for the per-row
      // attribution payload. Each value is a CSV header name; rows
      // missing the column / value are silently skipped.
      campaignId?: string;
      campaignName?: string;
      adSetId?: string;
      adSetName?: string;
      adId?: string;
      adName?: string;
      utmSource?: string;
      utmMedium?: string;
      utmCampaign?: string;
      utmTerm?: string;
      utmContent?: string;
    };
    defaultSource?: LeadSource;
    autoAssign?: boolean;
  }): Promise<{
    total: number;
    created: number;
    /** Phase D2 — D2.3: returned only when LEAD_ATTEMPTS_V2 is on
     *  for the tenant; falls back to 0 on flag-off API responses
     *  (the field is optional at the wire level for compat). */
    reactivated?: number;
    /** Phase D2 — D2.3: ambiguous matches the import sent to the
     *  WhatsApp review queue. Optional for the same flag-off
     *  compatibility reason as `reactivated`. */
    reviewQueued?: number;
    duplicates: number;
    errors: { row: number; reason: string }[];
  }> =>
    apiFetch('/leads/import', {
      method: 'POST',
      body: input,
    }),
};

// ───────────────────────────────────────────────────────────────────────
// P3-07 — tenant backup / export. Sensitive fields (access tokens,
// password hashes) are stripped server-side; the response is still
// considered HIGHLY sensitive — never log it.
// ───────────────────────────────────────────────────────────────────────

export interface TenantBackupSummary {
  exportedAt: string;
  tenant: { id: string; code: string; name: string };
  schemaVersion: number;
  rowCap: number;
  counts: Record<string, number>;
}

export const backupApi = {
  /**
   * Returns the full export envelope. The web side sums `counts` for
   * the summary and offers the same payload as a Blob download.
   */
  exportTenant: (): Promise<TenantBackupSummary & { data: unknown }> =>
    apiFetch<TenantBackupSummary & { data: unknown }>('/admin/backup/export'),
};

// ───────────────────────────────────────────────────────────────────────
// CRM — captains (read-only) (C18)
// ───────────────────────────────────────────────────────────────────────

export const captainsApi = {
  list: (
    query: {
      teamId?: string;
      status?: CaptainStatus;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedResult<Captain>> =>
    apiFetch<PaginatedResult<Captain>>('/captains', { query }),
  get: (id: string): Promise<Captain> => apiFetch<Captain>(`/captains/${id}`),
};

// ───────────────────────────────────────────────────────────────────────
// Captain documents + trip telemetry (P2-09)
// ───────────────────────────────────────────────────────────────────────

export interface UploadCaptainDocumentInput {
  kind: string;
  storageRef: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  expiresAt?: string | null;
}

export interface RecordTripInput {
  tripId: string;
  occurredAt: string;
  payload?: Record<string, unknown>;
}

export const captainDocumentsApi = {
  listForCaptain: (captainId: string, status?: string): Promise<CaptainDocument[]> =>
    apiFetch<CaptainDocument[]>(`/captains/${captainId}/documents`, {
      query: status ? { status } : undefined,
    }),
  upload: (captainId: string, input: UploadCaptainDocumentInput): Promise<CaptainDocument> =>
    apiFetch<CaptainDocument>(`/captains/${captainId}/documents`, {
      method: 'POST',
      body: input,
    }),
  review: (
    docId: string,
    input: { decision: 'approve' | 'reject'; notes?: string },
  ): Promise<CaptainDocument> =>
    apiFetch<CaptainDocument>(`/captain-documents/${docId}/review`, {
      method: 'POST',
      body: input,
    }),
  remove: (docId: string): Promise<void> =>
    apiFetch<void>(`/captain-documents/${docId}`, { method: 'DELETE' }),
};

export const captainTripsApi = {
  listForCaptain: (captainId: string): Promise<CaptainTripRow[]> =>
    apiFetch<CaptainTripRow[]>(`/captains/${captainId}/trips`),
  record: (captainId: string, input: RecordTripInput): Promise<RecordTripResult> =>
    apiFetch<RecordTripResult>(`/captains/${captainId}/trips`, {
      method: 'POST',
      body: input,
    }),
};

// ───────────────────────────────────────────────────────────────────────
// WhatsApp — conversations + messages (C22 / C23)
// ───────────────────────────────────────────────────────────────────────

/** Sprint 14 (D14) — triage queue filter. AND'd into the existing scope rule. */
export type ConversationQueue =
  | 'unassigned'
  | 'mine'
  | 'waiting_reply'
  | 'needs_review'
  | 'linked'
  | 'unlinked'
  | 'today';

/** Sprint 14 (D14) — scope-aware counts behind the inbox KPI cards. */
export interface ConversationInboxSummary {
  open: number;
  unassigned: number;
  mine: number;
  waitingReply: number;
  needsReview: number;
  linked: number;
  unlinked: number;
  today: number;
}

export const conversationsApi = {
  list: (
    query: {
      accountId?: string;
      status?: ConversationStatus;
      phone?: string;
      /** Sprint 18 (D18) — case-insensitive substring search across
       *  phone + contact displayName + linked-lead name. */
      search?: string;
      queue?: ConversationQueue;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PaginatedResult<WhatsAppConversation>> =>
    apiFetch<PaginatedResult<WhatsAppConversation>>('/conversations', { query }),
  /** Sprint 14 (D14) — KPI counts for the inbox triage header. */
  summary: (query: { accountId?: string } = {}): Promise<ConversationInboxSummary> =>
    apiFetch<ConversationInboxSummary>('/conversations/summary', { query }),
  linkLead: (id: string, leadId: string): Promise<{ id: string; leadId: string | null }> =>
    apiFetch<{ id: string; leadId: string | null }>(`/conversations/${id}/link-lead`, {
      method: 'POST',
      body: { leadId },
    }),
  handover: (
    id: string,
    input: {
      newAssigneeId: string;
      mode: 'full' | 'clean' | 'summary';
      summary?: string;
      notify?: boolean;
    },
  ): Promise<{
    conversationId: string;
    leadId: string;
    fromUserId: string | null;
    toUserId: string;
    mode: 'full' | 'clean' | 'summary';
  }> =>
    apiFetch<{
      conversationId: string;
      leadId: string;
      fromUserId: string | null;
      toUserId: string;
      mode: 'full' | 'clean' | 'summary';
    }>(`/conversations/${id}/handover`, { method: 'POST', body: input }),
  get: (id: string): Promise<WhatsAppConversation> =>
    apiFetch<WhatsAppConversation>(`/conversations/${id}`),
  listMessages: (id: string, query: { limit?: number } = {}): Promise<WhatsAppMessage[]> =>
    apiFetch<WhatsAppMessage[]>(`/conversations/${id}/messages`, { query }),
  sendText: (id: string, text: string): Promise<SendConversationMessageResult> =>
    apiFetch<SendConversationMessageResult>(`/conversations/${id}/messages`, {
      method: 'POST',
      body: { text },
    }),
  /** P2-12 — send a Meta-approved template; allowed even outside the 24h window. */
  sendTemplate: (
    id: string,
    input: { templateName: string; language: string; variables: string[] },
  ): Promise<SendConversationMessageResult> =>
    apiFetch<SendConversationMessageResult>(`/conversations/${id}/messages/template`, {
      method: 'POST',
      body: input,
    }),
  /** P2-12 — send media (image / document); gated by the 24h window. */
  sendMedia: (
    id: string,
    input: {
      kind: 'image' | 'document';
      mediaUrl: string;
      mediaMimeType?: string;
      caption?: string;
    },
  ): Promise<SendConversationMessageResult> =>
    apiFetch<SendConversationMessageResult>(`/conversations/${id}/messages/media`, {
      method: 'POST',
      body: input,
    }),
  /** D1.1 — clear the conversation's lead link without changing ownership. */
  unlinkLead: (id: string): Promise<{ id: string; leadId: string | null }> =>
    apiFetch<{ id: string; leadId: string | null }>(`/conversations/${id}/unlink-lead`, {
      method: 'POST',
    }),
  /** D1.1 — admin-style direct assignment override. */
  assign: (
    id: string,
    assigneeId: string,
  ): Promise<{ id: string; assignedToId: string; teamId: string | null }> =>
    apiFetch<{ id: string; assignedToId: string; teamId: string | null }>(
      `/conversations/${id}/assign`,
      { method: 'POST', body: { assigneeId } },
    ),
  /** D1.1 — close the conversation; ownership preserved for audit. */
  close: (id: string): Promise<{ id: string; status: string }> =>
    apiFetch<{ id: string; status: string }>(`/conversations/${id}/close`, { method: 'POST' }),
  /** D1.1 — reopen a closed conversation; rejected on partial-unique conflict. */
  reopen: (id: string): Promise<{ id: string; status: string }> =>
    apiFetch<{ id: string; status: string }>(`/conversations/${id}/reopen`, { method: 'POST' }),
};

// ───────────────────────────────────────────────────────────────────────
// Sprint 3 (D7.1) — Lead stage-transition approval requests
// (consumes /leads/:leadId/transition-requests +
//  /lead-transition-requests/:id/{approve|reject|cancel})
// ───────────────────────────────────────────────────────────────────────

export const transitionRequestsApi = {
  list: (leadId: string): Promise<LeadTransitionRequestRow[]> =>
    apiFetch<LeadTransitionRequestRow[]>(`/leads/${leadId}/transition-requests`),
  /**
   * Sprint 5 — calling user's transition requests across all leads
   * in the tenant. Used by the Sales Dashboard ("Returned to Me",
   * "Waiting Approval") and the TL Dashboard ("Approval Queue").
   */
  mine: (
    state?: 'pending' | 'rejected' | 'approved' | 'cancelled',
  ): Promise<LeadTransitionRequestRow[]> =>
    apiFetch<LeadTransitionRequestRow[]>('/lead-transition-requests/mine', {
      query: state ? { state } : {},
    }),
  approverQueue: (): Promise<LeadTransitionRequestRow[]> =>
    apiFetch<LeadTransitionRequestRow[]>('/lead-transition-requests/approver-queue'),
  request: (
    leadId: string,
    body: {
      toStageId: string;
      requestedStatusCode?: string;
      communicationMethod?: string;
      notes?: string;
      reasonCode?: string;
      reasonText?: string;
    },
  ): Promise<{ id: string }> =>
    apiFetch<{ id: string }>(`/leads/${leadId}/transition-requests`, {
      method: 'POST',
      body,
    }),
  approve: (id: string, body: { notes?: string } = {}): Promise<{ ok: true }> =>
    apiFetch<{ ok: true }>(`/lead-transition-requests/${id}/approve`, {
      method: 'POST',
      body,
    }),
  reject: (
    id: string,
    body: { reason: string; correctiveActionTitle?: string; correctiveDueAt?: string },
  ): Promise<{ ok: true }> =>
    apiFetch<{ ok: true }>(`/lead-transition-requests/${id}/reject`, {
      method: 'POST',
      body,
    }),
  cancel: (id: string): Promise<{ ok: true }> =>
    apiFetch<{ ok: true }>(`/lead-transition-requests/${id}/cancel`, { method: 'POST' }),
};

// ───────────────────────────────────────────────────────────────────────
// D1.1 — WhatsApp review queue (consumes /whatsapp/reviews)
// ───────────────────────────────────────────────────────────────────────

export const reviewsApi = {
  list: (
    query: { resolved?: boolean; limit?: number; offset?: number } = {},
  ): Promise<ReviewListResult> => apiFetch<ReviewListResult>('/whatsapp/reviews', { query }),
  count: (): Promise<{ unresolved: number }> =>
    apiFetch<{ unresolved: number }>('/whatsapp/reviews/count'),
  get: (id: string): Promise<WhatsAppConversationReview> =>
    apiFetch<WhatsAppConversationReview>(`/whatsapp/reviews/${id}`),
  resolve: (
    id: string,
    body: { resolution: ReviewResolution; leadId?: string },
  ): Promise<{ id: string; resolution: ReviewResolution; resolvedAt: string }> =>
    apiFetch<{ id: string; resolution: ReviewResolution; resolvedAt: string }>(
      `/whatsapp/reviews/${id}/resolve`,
      { method: 'POST', body },
    ),
};

/**
 * Phase D3 — D3.6: TL Review Queue (consumes /lead-reviews).
 *
 * Mirrors the WhatsApp reviews API shape — list / count / get / resolve.
 * Reasons + resolutions are server-validated; the UI just passes the
 * literal codes through.
 */
export const leadReviewsApi = {
  list: (
    query: {
      resolved?: boolean;
      reason?: LeadReviewReason;
      assignedToMe?: boolean;
      leadId?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<LeadReviewsListResponse> =>
    apiFetch<LeadReviewsListResponse>('/lead-reviews', { query }),
  count: (): Promise<{ unresolved: number }> =>
    apiFetch<{ unresolved: number }>('/lead-reviews/count'),
  get: (id: string): Promise<LeadReviewRow> => apiFetch<LeadReviewRow>(`/lead-reviews/${id}`),
  resolve: (
    id: string,
    body: { resolution: LeadReviewResolution; notes?: string },
  ): Promise<{ id: string; resolution: LeadReviewResolution; childReviewId?: string }> =>
    apiFetch(`/lead-reviews/${id}/resolve`, { method: 'POST', body }),
};

// ───────────────────────────────────────────────────────────────────────
// D1.1 — Contacts (consumes /contacts)
// ───────────────────────────────────────────────────────────────────────

export const contactsApi = {
  get: (id: string): Promise<Contact> => apiFetch<Contact>(`/contacts/${id}`),
  update: (
    id: string,
    body: { displayName?: string | null; language?: string | null },
  ): Promise<Contact> => apiFetch<Contact>(`/contacts/${id}`, { method: 'PATCH', body }),
};

/**
 * P2-12 — admin CRUD over the WhatsApp template picker.
 */
export interface CreateWhatsAppTemplateInput {
  accountId: string;
  name: string;
  language: string;
  category: 'marketing' | 'utility' | 'authentication';
  bodyText: string;
  status?: 'approved' | 'paused' | 'rejected';
}

export const whatsappTemplatesApi = {
  list: (
    query: { accountId?: string; status?: 'approved' | 'paused' | 'rejected' } = {},
  ): Promise<WhatsAppTemplateRow[]> =>
    apiFetch<WhatsAppTemplateRow[]>('/whatsapp/templates', { query }),
  get: (id: string): Promise<WhatsAppTemplateRow> =>
    apiFetch<WhatsAppTemplateRow>(`/whatsapp/templates/${id}`),
  create: (input: CreateWhatsAppTemplateInput): Promise<WhatsAppTemplateRow> =>
    apiFetch<WhatsAppTemplateRow>('/whatsapp/templates', { method: 'POST', body: input }),
  update: (
    id: string,
    input: {
      bodyText?: string;
      category?: 'marketing' | 'utility' | 'authentication';
      status?: 'approved' | 'paused' | 'rejected';
    },
  ): Promise<WhatsAppTemplateRow> =>
    apiFetch<WhatsAppTemplateRow>(`/whatsapp/templates/${id}`, {
      method: 'PATCH',
      body: input,
    }),
  remove: (id: string): Promise<void> =>
    apiFetch<void>(`/whatsapp/templates/${id}`, { method: 'DELETE' }),
};

// ───────────────────────────────────────────────────────────────────────
// WhatsApp accounts — read-only list for the inbox account filter (C24)
// ───────────────────────────────────────────────────────────────────────

/**
 * The full accounts CRUD ships in the admin module (C24A). The agent
 * inbox only needs the list, so this is a thin read-only surface that
 * intentionally does not re-export create/update/enable/disable/test —
 * those belong on the admin client.
 */
export const whatsappAccountsApi = {
  list: (): Promise<WhatsAppAccount[]> => apiFetch<WhatsAppAccount[]>('/whatsapp/accounts'),
};

// ───────────────────────────────────────────────────────────────────────
// Bonuses (C32)
// ───────────────────────────────────────────────────────────────────────

export interface CreateBonusRuleInput {
  companyId: string;
  countryId: string;
  teamId?: string | null;
  roleId?: string | null;
  bonusType: BonusType;
  trigger: string;
  amount: string;
  isActive?: boolean;
}

export const bonusesApi = {
  list: (): Promise<BonusRule[]> => apiFetch<BonusRule[]>('/bonuses'),
  get: (id: string): Promise<BonusRule> => apiFetch<BonusRule>(`/bonuses/${id}`),
  create: (input: CreateBonusRuleInput): Promise<BonusRule> =>
    apiFetch<BonusRule>('/bonuses', { method: 'POST', body: input }),
  update: (id: string, input: Partial<CreateBonusRuleInput>): Promise<BonusRule> =>
    apiFetch<BonusRule>(`/bonuses/${id}`, { method: 'PATCH', body: input }),
  enable: (id: string): Promise<BonusRule> =>
    apiFetch<BonusRule>(`/bonuses/${id}/enable`, { method: 'POST' }),
  disable: (id: string): Promise<BonusRule> =>
    apiFetch<BonusRule>(`/bonuses/${id}/disable`, { method: 'POST' }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/bonuses/${id}`, { method: 'DELETE' }),
};

// ───────────────────────────────────────────────────────────────────────
// Bonus accruals (P2-03) — read + status transitions
// ───────────────────────────────────────────────────────────────────────

export const bonusAccrualsApi = {
  /** Calling user's accruals (newest first). */
  mine: (query: { status?: BonusAccrualStatus } = {}): Promise<BonusAccrual[]> =>
    apiFetch<BonusAccrual[]>('/bonus-accruals/mine', {
      query: query.status ? { status: query.status } : undefined,
    }),
  /** Tenant-wide list (admin). */
  list: (
    query: { status?: BonusAccrualStatus; recipientUserId?: string } = {},
  ): Promise<BonusAccrual[]> =>
    apiFetch<BonusAccrual[]>('/bonus-accruals', {
      query: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.recipientUserId ? { recipientUserId: query.recipientUserId } : {}),
      },
    }),
  setStatus: (id: string, status: BonusAccrualStatus): Promise<BonusAccrual> =>
    apiFetch<BonusAccrual>(`/bonus-accruals/${id}/status`, {
      method: 'POST',
      body: { status },
    }),
};

// ───────────────────────────────────────────────────────────────────────
// Competitions (C33)
// ───────────────────────────────────────────────────────────────────────

export interface CreateCompetitionInput {
  name: string;
  companyId?: string | null;
  countryId?: string | null;
  teamId?: string | null;
  startDate: string;
  endDate: string;
  metric: CompetitionMetric;
  reward: string;
  status?: CompetitionStatus;
}

export interface LeaderboardEntry {
  userId: string | null;
  name: string;
  email: string | null;
  score: number;
}

// ───────────────────────────────────────────────────────────────────────
// Notifications (P2-02)
// ───────────────────────────────────────────────────────────────────────

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'danger';

export interface NotificationRow {
  id: string;
  tenantId: string;
  /** Sprint 9 (D9) — nullable when the row is team-targeted. */
  recipientUserId: string | null;
  /** Sprint 9 (D9) — set when the notification targets a whole team. */
  recipientTeamId: string | null;
  kind: string;
  title: string;
  body: string | null;
  /** Sprint 9 (D9) — info/success/warning/danger. Drives the dot colour. */
  severity: NotificationSeverity | null;
  /** Sprint 9 (D9) — relative path the bell click navigates to. */
  actionUrl: string | null;
  payload: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

export const notificationsApi = {
  list: (query: { unread?: boolean; limit?: number } = {}): Promise<NotificationRow[]> =>
    apiFetch<NotificationRow[]>('/notifications', {
      query: {
        ...(query.unread ? { unread: '1' } : {}),
        ...(query.limit ? { limit: String(query.limit) } : {}),
      },
    }),
  unreadCount: (): Promise<{ count: number }> =>
    apiFetch<{ count: number }>('/notifications/unread-count'),
  markRead: (id: string): Promise<NotificationRow> =>
    apiFetch<NotificationRow>(`/notifications/${id}/read`, { method: 'POST' }),
  markAllRead: (): Promise<{ count: number }> =>
    apiFetch<{ count: number }>('/notifications/read-all', { method: 'POST' }),
};

// ───────────────────────────────────────────────────────────────────────
// Presence (Sprint 10 / D10)
// ───────────────────────────────────────────────────────────────────────

export type PresenceStatus = 'online' | 'away' | 'busy' | 'offline';

export interface OwnPresenceRow {
  userId: string;
  status: PresenceStatus;
  lastSeenAt: string;
  lastActiveAt: string | null;
  connectedAt: string | null;
  busyUntil: string | null;
  currentContext: string | null;
  currentEntityType: string | null;
  currentEntityId: string | null;
}

export interface OtherPresenceRow {
  userId: string;
  status: PresenceStatus;
  lastSeenAt: string;
  currentContext: string | null;
}

export const presenceApi = {
  /**
   * Sprint 10 (D10) — periodic "I'm here". Server-side throttle
   * skips re-writes within 45 s; the client should send at most
   * one per minute when the tab is visible.
   */
  heartbeat: (
    body: { context?: string; entityType?: string; entityId?: string } = {},
  ): Promise<OwnPresenceRow> =>
    apiFetch<OwnPresenceRow>('/presence/heartbeat', { method: 'POST', body }),
  /**
   * Sprint 10 (D10) — interaction event. Pass `busy: true` to
   * enter the in-action window (3 min default).
   */
  activity: (
    body: {
      context?: string;
      entityType?: string;
      entityId?: string;
      busy?: boolean;
    } = {},
  ): Promise<OwnPresenceRow> =>
    apiFetch<OwnPresenceRow>('/presence/activity', { method: 'POST', body }),
  me: (): Promise<OwnPresenceRow> => apiFetch<OwnPresenceRow>('/presence/me'),
  listForUsers: (query: { ids: readonly string[] }): Promise<{ items: OtherPresenceRow[] }> =>
    apiFetch<{ items: OtherPresenceRow[] }>('/presence/users', {
      query: { ids: query.ids.join(',') },
    }),
};

// ───────────────────────────────────────────────────────────────────────
// Lead Documents (Sprint 12 / D12)
// ───────────────────────────────────────────────────────────────────────

export type LeadDocumentStatus =
  | 'missing'
  | 'uploaded'
  | 'accepted'
  | 'rejected'
  | 'needs_resubmission';

export interface LeadDocumentRow {
  id: string;
  tenantId: string;
  leadId: string;
  type: string;
  label: string | null;
  status: LeadDocumentStatus;
  fileName: string | null;
  fileUrl: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  /** Sprint 16 (D16) — private storage references; never exposed to
   *  the browser as a URL. The UI keys "has a file?" off
   *  `storageProvider !== null` and downloads via the protected
   *  GET /leads/:id/documents/:id/file endpoint. */
  storageKey?: string | null;
  storageProvider?: string | null;
  fileHash?: string | null;
  uploadedById: string | null;
  uploadedBy: { id: string; name: string; email: string } | null;
  reviewedById: string | null;
  reviewedBy: { id: string; name: string; email: string } | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Sprint 12 (D12) — registry of the standard 4 required types
 *  rendered in the UI even when no row exists in the database. */
export const LEAD_DOCUMENT_DEFAULT_TYPES = [
  'national_id',
  'driving_license',
  'vehicle_license',
  'profile_photo',
] as const;

export const leadDocumentsApi = {
  listForLead: (
    leadId: string,
    query: { status?: LeadDocumentStatus; type?: string } = {},
  ): Promise<LeadDocumentRow[]> =>
    apiFetch<LeadDocumentRow[]>(`/leads/${leadId}/documents`, {
      query: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.type ? { type: query.type } : {}),
      },
    }),
  create: (
    leadId: string,
    body: {
      type: string;
      label?: string;
      status?: 'missing' | 'uploaded';
      fileName?: string;
      mimeType?: string;
      sizeBytes?: number;
      note?: string;
    },
  ): Promise<{ id: string }> =>
    apiFetch<{ id: string }>(`/leads/${leadId}/documents`, { method: 'POST', body }),
  update: (
    leadId: string,
    documentId: string,
    body: {
      label?: string;
      status?: LeadDocumentStatus;
      fileName?: string;
      mimeType?: string;
      sizeBytes?: number;
      rejectionReason?: string;
      note?: string;
    },
  ): Promise<{ id: string }> =>
    apiFetch<{ id: string }>(`/leads/${leadId}/documents/${documentId}`, {
      method: 'PATCH',
      body,
    }),
  /**
   * Sprint 16 (D16) — multipart upload. Posts a single `file` field
   * via FormData with the Bearer token attached; on failure surfaces
   * the same ApiError envelope as the rest of the client so the UI
   * can render typed codes (lead.document.unsupported_type,
   * lead.document.too_large, …).
   */
  async upload(leadId: string, documentId: string, file: File): Promise<{ id: string }> {
    const token = getAccessToken();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const form = new FormData();
    form.append('file', file, file.name);
    const url = `${API_BASE_URL}${API_VERSION_PREFIX}/leads/${leadId}/documents/${documentId}/upload`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: form,
      credentials: 'omit',
      cache: 'no-store',
    });
    if (res.status === 204) return { id: documentId };
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    if (!res.ok) {
      const obj = parsed as Record<string, unknown> | null;
      const inner = (obj && (obj['message'] as Record<string, unknown> | string)) ??
        obj ?? { message: text };
      let code: string | null = null;
      let message: string = res.statusText;
      if (typeof inner === 'string') {
        message = inner;
      } else if (inner && typeof inner === 'object') {
        const i = inner as Record<string, unknown>;
        if (typeof i['code'] === 'string') code = i['code'] as string;
        if (typeof i['message'] === 'string') message = i['message'] as string;
      }
      throw new ApiError(res.status, code, message, parsed);
    }
    return parsed as { id: string };
  },
  /**
   * Sprint 16 (D16) — fetch the protected file as a Blob so the UI
   * can render it via `URL.createObjectURL()` (inline preview) or
   * trigger a download. The Bearer token is required so we cannot
   * use a plain `<img src>` pointing at the API; this helper lets
   * the UI hold the bytes in a short-lived blob URL instead.
   */
  async downloadFile(
    leadId: string,
    documentId: string,
  ): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
    const token = getAccessToken();
    const headers: Record<string, string> = { Accept: '*/*' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const url = `${API_BASE_URL}${API_VERSION_PREFIX}/leads/${leadId}/documents/${documentId}/file`;
    const res = await fetch(url, { headers, credentials: 'omit', cache: 'no-store' });
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }
      const obj = parsed as Record<string, unknown> | null;
      const inner = (obj && (obj['message'] as Record<string, unknown> | string)) ?? obj ?? null;
      let code: string | null = null;
      let message: string = res.statusText;
      if (inner && typeof inner === 'object') {
        const i = inner as Record<string, unknown>;
        if (typeof i['code'] === 'string') code = i['code'] as string;
        if (typeof i['message'] === 'string') message = i['message'] as string;
      }
      throw new ApiError(res.status, code, message, parsed);
    }
    const blob = await res.blob();
    // Pull the server-side filename out of Content-Disposition when
    // present so the UI download button matches the operator's intent.
    const disposition = res.headers.get('content-disposition') ?? '';
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/iu);
    const asciiMatch = disposition.match(/filename="([^"]+)"/iu);
    let fileName = 'document';
    if (utf8Match) {
      try {
        fileName = decodeURIComponent(utf8Match[1]!);
      } catch {
        // fall through to ascii
      }
    }
    if (fileName === 'document' && asciiMatch) fileName = asciiMatch[1]!;
    const mimeType = res.headers.get('content-type') ?? blob.type ?? 'application/octet-stream';
    return { blob, fileName, mimeType };
  },
};

// ───────────────────────────────────────────────────────────────────────
// Lead Partner Targets (Sprint 13 / D13)
// ───────────────────────────────────────────────────────────────────────

export type LeadPartnerTargetStatus =
  | 'target'
  | 'not_started'
  | 'contacted'
  | 'signup_started'
  | 'matched'
  | 'rejected'
  | 'inactive';

export interface LeadPartnerTargetRow {
  id: string;
  tenantId: string;
  leadId: string;
  partnerSourceId: string;
  partnerSource: {
    id: string;
    partnerCode: string;
    displayName: string;
    companyId: string | null;
    countryId: string | null;
  } | null;
  status: LeadPartnerTargetStatus;
  countryId: string | null;
  country: { id: string; code: string; name: string } | null;
  teamId: string | null;
  team: { id: string; name: string } | null;
  ownerUserId: string | null;
  owner: { id: string; name: string; email: string } | null;
  createdById: string;
  createdBy: { id: string; name: string; email: string } | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export const leadPartnerTargetsApi = {
  listForLead: (
    leadId: string,
    query: { status?: LeadPartnerTargetStatus; partnerSourceId?: string } = {},
  ): Promise<LeadPartnerTargetRow[]> =>
    apiFetch<LeadPartnerTargetRow[]>(`/leads/${leadId}/partner-targets`, {
      query: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.partnerSourceId ? { partnerSourceId: query.partnerSourceId } : {}),
      },
    }),
  create: (
    leadId: string,
    body: {
      partnerSourceId: string;
      status?: LeadPartnerTargetStatus;
      countryId?: string;
      teamId?: string;
      ownerUserId?: string;
      note?: string;
    },
  ): Promise<{ id: string }> =>
    apiFetch<{ id: string }>(`/leads/${leadId}/partner-targets`, { method: 'POST', body }),
  /**
   * Sprint 17 (D17) — partial update of an existing target.
   *
   * Three-way null semantics on every nullable field: `undefined`
   * skips, `null` clears, a value sets. `partnerSourceId` is
   * intentionally not on this body — operators who want a different
   * partner journey create a new target.
   */
  update: (
    leadId: string,
    targetId: string,
    body: {
      status?: LeadPartnerTargetStatus;
      countryId?: string | null;
      teamId?: string | null;
      ownerUserId?: string | null;
      note?: string | null;
    },
  ): Promise<{ id: string }> =>
    apiFetch<{ id: string }>(`/leads/${leadId}/partner-targets/${targetId}`, {
      method: 'PATCH',
      body,
    }),
};

// ───────────────────────────────────────────────────────────────────────
// Audit (C40)
// ───────────────────────────────────────────────────────────────────────

export interface AuditRow {
  source: 'audit_event' | 'lead_activity';
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  actorUserId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

/**
 * Phase D5 — D5.11: allow-listed audit-action group entry. Drives
 * the chip strip on /admin/audit.
 */
export interface AuditActionGroupEntry {
  /** SAFE allow-list code (snake_case). */
  readonly code: string;
  /** Canonical action prefixes the server ORs into the filter. */
  readonly actionPrefixes: readonly string[];
}

export const auditApi = {
  list: (
    query: {
      limit?: number;
      before?: string;
      action?: string;
      /**
       * Phase D5 — D5.11: allow-listed group code (rbac /
       * tenant_export / etc.). The server validates against
       * `AUDIT_ACTION_GROUPS`; unknown codes throw
       * `audit.action_prefix.unknown`.
       */
      actionPrefix?: string;
      /**
       * Phase D5 — D5.11: narrow to one specific audit_event row
       * (drops the lead_activities half of the stream).
       */
      entityId?: string;
    } = {},
  ): Promise<AuditRow[]> => apiFetch<AuditRow[]>('/audit', { query }),
  /**
   * Phase D5 — D5.11: list the allow-listed action groups so the
   * chip strip renders against the same source of truth the server
   * enforces.
   */
  listActionGroups: (): Promise<{ groups: readonly AuditActionGroupEntry[] }> =>
    apiFetch<{ groups: readonly AuditActionGroupEntry[] }>('/audit/action-groups'),
};

// ───────────────────────────────────────────────────────────────────────
// Reports (C38)
// ───────────────────────────────────────────────────────────────────────

export interface ReportFilters {
  companyId?: string;
  countryId?: string;
  teamId?: string;
  from?: string;
  to?: string;
}

export interface SummaryReport {
  totalLeads: number;
  leadsByStage: Array<{ stageCode: string; stageName: string; count: number }>;
  overdueCount: number;
  dueTodayCount: number;
  followUpsPending: number;
  followUpsDone: number;
  activations: number;
  conversionRate: number | null;
}

export type TimeseriesMetric = 'leads_created' | 'activations' | 'first_trips';

export interface TimeseriesPoint {
  date: string;
  count: number;
}

export interface TimeseriesReport {
  metric: TimeseriesMetric;
  from: string;
  to: string;
  points: TimeseriesPoint[];
}

export const reportsApi = {
  summary: (filters: ReportFilters = {}): Promise<SummaryReport> =>
    apiFetch<SummaryReport>('/reports/summary', {
      query: { ...filters } as Record<string, string | undefined>,
    }),
  timeseries: (filters: ReportFilters & { metric: TimeseriesMetric }): Promise<TimeseriesReport> =>
    apiFetch<TimeseriesReport>('/reports/timeseries', {
      query: { ...filters } as Record<string, string | undefined>,
    }),
  /**
   * P2-11 — returns the URL for the CSV export, with the access
   * token embedded in the Authorization header via a fetch + blob
   * download. Browser-friendly: triggers a download by clicking
   * a synthesised <a> with `download="..."`.
   */
  exportCsvUrl: (filters: ReportFilters = {}): string => {
    const url = new URL(`${API_BASE_URL}${API_VERSION_PREFIX}/reports/export.csv`);
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    return url.toString();
  },
};

// ───────────────────────────────────────────────────────────────────────
// Follow-ups (C36)
// ───────────────────────────────────────────────────────────────────────

export interface CreateFollowUpInput {
  actionType: FollowUpActionType;
  dueAt: string;
  note?: string;
  assignedToId?: string | null;
}

export const followUpsApi = {
  mine: (
    query: { status?: 'pending' | 'overdue' | 'done' | 'all'; limit?: number } = {},
  ): Promise<LeadFollowUp[]> => apiFetch<LeadFollowUp[]>('/follow-ups/mine', { query }),
  /**
   * Phase A — A5: bell-badge counters. Returns
   * `{ overdueCount, dueTodayCount }` for the calling user.
   * `dueToday` is computed in the tenant's IANA timezone.
   */
  meSummary: (): Promise<FollowUpSummary> => apiFetch<FollowUpSummary>('/follow-ups/me/summary'),
  /**
   * P3-04 — calendar feed. `from` and `to` are ISO datetimes; `mine`
   * defaults to '1' (caller only). The web calendar passes the
   * month-grid bounds as the window.
   */
  calendar: (query: {
    from: string;
    to: string;
    mine?: '0' | '1';
    limit?: number;
  }): Promise<LeadFollowUp[]> => apiFetch<LeadFollowUp[]>('/follow-ups/calendar', { query }),
  listForLead: (leadId: string): Promise<LeadFollowUp[]> =>
    apiFetch<LeadFollowUp[]>(`/leads/${leadId}/follow-ups`),
  create: (leadId: string, input: CreateFollowUpInput): Promise<LeadFollowUp> =>
    apiFetch<LeadFollowUp>(`/leads/${leadId}/follow-ups`, { method: 'POST', body: input }),
  /**
   * Phase A — A5: snooze (push the row out of active windows) or
   * un-snooze a follow-up. Pass `snoozedUntil: null` to clear.
   * Server rejects past timestamps with `follow_up.snoozed_in_past`.
   */
  update: (id: string, input: { snoozedUntil?: string | null }): Promise<LeadFollowUp> =>
    apiFetch<LeadFollowUp>(`/follow-ups/${id}`, { method: 'PATCH', body: input }),
  complete: (id: string): Promise<LeadFollowUp> =>
    apiFetch<LeadFollowUp>(`/follow-ups/${id}/complete`, { method: 'POST' }),
  remove: (id: string): Promise<void> => apiFetch<void>(`/follow-ups/${id}`, { method: 'DELETE' }),
};

export const competitionsApi = {
  list: (): Promise<Competition[]> => apiFetch<Competition[]>('/competitions'),
  get: (id: string): Promise<Competition> => apiFetch<Competition>(`/competitions/${id}`),
  create: (input: CreateCompetitionInput): Promise<Competition> =>
    apiFetch<Competition>('/competitions', { method: 'POST', body: input }),
  update: (id: string, input: Partial<CreateCompetitionInput>): Promise<Competition> =>
    apiFetch<Competition>(`/competitions/${id}`, { method: 'PATCH', body: input }),
  setStatus: (id: string, status: CompetitionStatus): Promise<Competition> =>
    apiFetch<Competition>(`/competitions/${id}/status`, { method: 'POST', body: { status } }),
  remove: (id: string): Promise<void> =>
    apiFetch<void>(`/competitions/${id}`, { method: 'DELETE' }),
  leaderboard: (id: string): Promise<LeaderboardEntry[]> =>
    apiFetch<LeaderboardEntry[]>(`/competitions/${id}/leaderboard`),
};

// ───────────────────────────────────────────────────────────────────────
// Meta lead-ad sources (P2-06) — admin CRUD for the Meta lead-gen
// webhook routing rows. The webhook itself is public + tenant-less, so
// this admin surface only manages the configuration entries.
// ───────────────────────────────────────────────────────────────────────

export interface CreateMetaLeadSourceInput {
  displayName: string;
  pageId: string;
  formId?: string | null;
  verifyToken: string;
  appSecret?: string | null;
  defaultSource?: LeadSource;
  /** V1 flat or V2 versioned envelope — the new admin UI emits V2. */
  fieldMapping: MetaFieldMappingAny;
  isActive?: boolean;
  // Sprint M2 — OAuth wiring + Graph snapshots + operator taxonomy.
  oauthConnectionId?: string | null;
  pageName?: string | null;
  formName?: string | null;
  project?: string | null;
  channel?: string | null;
  campaign?: string | null;
}

export const metaLeadSourcesApi = {
  list: (): Promise<MetaLeadSource[]> => apiFetch<MetaLeadSource[]>('/meta-lead-sources'),
  get: (id: string): Promise<MetaLeadSource> =>
    apiFetch<MetaLeadSource>(`/meta-lead-sources/${id}`),
  create: (input: CreateMetaLeadSourceInput): Promise<MetaLeadSource> =>
    apiFetch<MetaLeadSource>('/meta-lead-sources', { method: 'POST', body: input }),
  update: (id: string, input: Partial<CreateMetaLeadSourceInput>): Promise<MetaLeadSource> =>
    apiFetch<MetaLeadSource>(`/meta-lead-sources/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string): Promise<void> =>
    apiFetch<void>(`/meta-lead-sources/${id}`, { method: 'DELETE' }),
};

// ───────────────────────────────────────────────────────────────────────
// Sprint M2 / Phase 3 — Meta OAuth + Graph admin proxy.
//
// The OAuth dance itself is a server-side redirect chain
// (/api/v1/meta/auth/initiate -> Facebook -> /callback). The frontend
// only needs typed read access for the modal's cascading dropdowns
// (pages -> forms -> form questions) and the connection picker.
// ───────────────────────────────────────────────────────────────────────

export const metaAdminApi = {
  /**
   * Authorize-URL flavour of /meta/auth/initiate (Phase 2). Returns
   * the Facebook OAuth dialog URL as JSON so the admin SPA can open
   * it in a popup with `window.open` — a top-level redirect through
   * /initiate would also work but couldn't carry the Bearer token.
   */
  getAuthorizeUrl: (returnTo: string): Promise<{ authorizeUrl: string }> =>
    apiFetch<{ authorizeUrl: string }>(
      `/meta/auth/authorize-url?returnTo=${encodeURIComponent(returnTo)}`,
    ),
  listConnections: (): Promise<MetaOAuthConnectionSummary[]> =>
    apiFetch<MetaOAuthConnectionSummary[]>('/meta/connections'),
  getPages: (connectionId: string): Promise<MetaGraphPage[]> =>
    apiFetch<MetaGraphPage[]>(`/meta/pages?connectionId=${encodeURIComponent(connectionId)}`),
  getForms: (connectionId: string, pageId: string): Promise<MetaGraphForm[]> =>
    apiFetch<MetaGraphForm[]>(
      `/meta/forms?connectionId=${encodeURIComponent(connectionId)}&pageId=${encodeURIComponent(pageId)}`,
    ),
  getFormQuestions: (connectionId: string, formId: string): Promise<MetaGraphFormQuestion[]> =>
    apiFetch<MetaGraphFormQuestion[]>(
      `/meta/form-questions?connectionId=${encodeURIComponent(connectionId)}&formId=${encodeURIComponent(formId)}`,
    ),
};

// ───────────────────────────────────────────────────────────────────────
// Tenant settings (P2-08) — timezone / SLA window / default dial code.
// ───────────────────────────────────────────────────────────────────────

export interface UpdateTenantSettingsInput {
  timezone?: string;
  slaMinutes?: number;
  defaultDialCode?: string;
  /** PL-3 — replace the rule list (omit to leave unchanged). */
  distributionRules?: { source: LeadSource; assigneeUserId: string }[];
}

/**
 * Phase D2 — D2.4: tenant duplicate / reactivation rules.
 *
 * Stored as a JSONB column on `tenant_settings.duplicate_rules` and
 * exposed via two dedicated endpoints (separate capability from
 * `tenant.settings.write`). NULL on the column = use the locked
 * product defaults; the backend always returns a fully-populated
 * config object so the UI never has to merge with defaults itself.
 */
export type OwnershipOnReactivation = 'route_engine' | 'previous_owner' | 'unassigned';
export type CaptainBehavior = 'always_review';
export type WonBehavior = 'always_review';

export interface DuplicateRulesConfig {
  reactivateLostAfterDays: number;
  reactivateNoAnswerAfterDays: number;
  reactivateNoAnswerLostReasonCodes: string[];
  captainBehavior: CaptainBehavior;
  wonBehavior: WonBehavior;
  ownershipOnReactivation: OwnershipOnReactivation;
  crossPipelineMatch: boolean;
}

/** Every field optional — the panel sends only what changed. */
export type DuplicateRulesPatch = Partial<DuplicateRulesConfig>;

export const tenantSettingsApi = {
  get: (): Promise<TenantSettingsRow> => apiFetch<TenantSettingsRow>('/tenant/settings'),
  update: (input: UpdateTenantSettingsInput): Promise<TenantSettingsRow> =>
    apiFetch<TenantSettingsRow>('/tenant/settings', { method: 'PATCH', body: input }),
  /** D2.4 — read the per-tenant duplicate / reactivation rules. */
  getDuplicateRules: (): Promise<DuplicateRulesConfig> =>
    apiFetch<DuplicateRulesConfig>('/tenant/settings/duplicate-rules'),
  /** D2.4 — write the per-tenant duplicate / reactivation rules. */
  updateDuplicateRules: (input: DuplicateRulesPatch): Promise<DuplicateRulesConfig> =>
    apiFetch<DuplicateRulesConfig>('/tenant/settings/duplicate-rules', {
      method: 'PATCH',
      body: input,
    }),
  /** D3.7 — read the per-tenant SLA escalation policy. */
  getEscalationRules: (): Promise<EscalationRulesConfig> =>
    apiFetch<EscalationRulesConfig>('/tenant/settings/escalation-rules'),
  /** D3.7 — write the per-tenant SLA escalation policy. Full object
   *  (no partial PATCH) so the server-side audit can compute a
   *  meaningful before/after diff. */
  updateEscalationRules: (input: EscalationRulesConfig): Promise<EscalationRulesConfig> =>
    apiFetch<EscalationRulesConfig>('/tenant/settings/escalation-rules', {
      method: 'PATCH',
      body: input,
    }),
  /** Sprint 15 (D15) — read tenant branding (logo URL, theme colors, etc.). */
  getBranding: (): Promise<TenantBranding> => apiFetch<TenantBranding>('/tenant/settings/branding'),
  /** Sprint 15 (D15) — partial PATCH; undefined keeps, null clears, value sets. */
  updateBranding: (input: UpdateTenantBrandingInput): Promise<TenantBranding> =>
    apiFetch<TenantBranding>('/tenant/settings/branding', { method: 'PATCH', body: input }),
};

/**
 * Sprint 15 (D15) — tenant branding shape.
 *
 * All fields are nullable: a fresh tenant has no branding set; the
 * Settings UI and the sidebar/login renderers fall back to the
 * approved design defaults when a value is null.
 */
export interface TenantBranding {
  tenantId: string;
  systemName: string | null;
  workspaceName: string | null;
  logoUrl: string | null;
  faviconUrl: string | null;
  loginImageUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  sidebarBgColor: string | null;
  sidebarHoverColor: string | null;
  updatedAt: string | null;
  updatedById: string | null;
}

/**
 * Three-way null semantics:
 *   - omitted → field is unchanged on the server
 *   - `null`  → field is cleared
 *   - value   → field is set
 */
export interface UpdateTenantBrandingInput {
  systemName?: string | null;
  workspaceName?: string | null;
  logoUrl?: string | null;
  faviconUrl?: string | null;
  loginImageUrl?: string | null;
  primaryColor?: string | null;
  accentColor?: string | null;
  sidebarBgColor?: string | null;
  sidebarHoverColor?: string | null;
}

/**
 * Phase D3 — D3.7: agent-workspace "Needs attention now" feed.
 *
 * Compact, sanitised endpoint for the calling agent. Returns three
 * lists; the workspace renders them as separate cards. Capability:
 * `lead.read` — every operational role already holds it.
 */
export const agentWorkspaceApi = {
  needsAttention: (): Promise<NeedsAttentionResponse> =>
    apiFetch<NeedsAttentionResponse>('/agent/needs-attention'),
};

/**
 * Phase D4 — D4.2: Partner Data Hub admin client.
 *
 * Configuration only — no sync, no Google Sheets calls. The
 * `credentials` field flows ONLY through Create / Update bodies;
 * responses never carry plaintext or ciphertext credentials, only
 * `hasCredentials` / `lastTestedAt` / `connectionStatus`.
 */
export const partnerSourcesApi = {
  list: (
    query: {
      companyId?: string;
      countryId?: string;
      partnerCode?: string;
      isActive?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PartnerSourcesListResponse> =>
    apiFetch<PartnerSourcesListResponse>('/partner-sources', { query }),
  get: (id: string): Promise<PartnerSourceRow> =>
    apiFetch<PartnerSourceRow>(`/partner-sources/${id}`),
  create: (body: CreatePartnerSourceInput): Promise<PartnerSourceRow> =>
    apiFetch<PartnerSourceRow>('/partner-sources', { method: 'POST', body }),
  update: (id: string, body: UpdatePartnerSourceInput): Promise<PartnerSourceRow> =>
    apiFetch<PartnerSourceRow>(`/partner-sources/${id}`, { method: 'PATCH', body }),
  disable: (id: string): Promise<PartnerSourceRow> =>
    apiFetch<PartnerSourceRow>(`/partner-sources/${id}`, { method: 'DELETE' }),
  testConnection: (id: string): Promise<PartnerConnectionTestResult> =>
    apiFetch<PartnerConnectionTestResult>(`/partner-sources/${id}/test-connection`, {
      method: 'POST',
    }),
  /** D4.3 — manual sync trigger (no upload). For Google Sheets
   *  sources the adapter is currently a seam and the run will land
   *  as `failed` with `partner.adapter.not_wired`. */
  sync: (id: string): Promise<PartnerSyncRunResult> =>
    apiFetch<PartnerSyncRunResult>(`/partner-sources/${id}/sync`, { method: 'POST' }),
  /** D4.3 — manual upload sync. Source must have
   *  `adapter='manual_upload'`. */
  syncUpload: (id: string, csv: string): Promise<PartnerSyncRunResult> =>
    apiFetch<PartnerSyncRunResult>(`/partner-sources/${id}/sync-upload`, {
      method: 'POST',
      body: { csv },
    }),
};

/**
 * Phase D4 — D4.4: PartnerVerification read-only client.
 *
 * Returns the projection per active partner source visible to the
 * caller. `explicitCheck=true` audits the read as a deliberate
 * "Check now" action; default page-load reads do NOT audit.
 */
export const partnerVerificationApi = {
  forLead: (
    leadId: string,
    opts: { partnerSourceId?: string; explicitCheck?: boolean } = {},
  ): Promise<PartnerVerificationResult> => {
    const query: Record<string, string> = {};
    if (opts.partnerSourceId) query['partnerSourceId'] = opts.partnerSourceId;
    if (opts.explicitCheck) query['explicitCheck'] = '1';
    return apiFetch<PartnerVerificationResult>(`/partner-verification/leads/${leadId}`, {
      query,
    });
  },
  /** D4.5 — controlled merge of selected partner fields into the
   *  lead's captain. Capability: `partner.merge.write`. */
  merge: (leadId: string, body: PartnerMergeRequest): Promise<PartnerMergeResult> =>
    apiFetch<PartnerMergeResult>(`/partner-verification/leads/${leadId}/merge`, {
      method: 'POST',
      body,
    }),
  /** D4.5 — list partner evidence rows on a lead. */
  evidence: (leadId: string): Promise<LeadEvidenceRow[]> =>
    apiFetch<LeadEvidenceRow[]>(`/partner-verification/leads/${leadId}/evidence`),
  /**
   * D4.8 — evidence-only attach. Pins a partner snapshot record to
   * a lead as `LeadEvidence` without mutating Captain / Lead /
   * controlled-merge fields. Capability: `partner.evidence.write`.
   */
  attachEvidence: (
    leadId: string,
    body: PartnerAttachEvidenceRequest,
  ): Promise<PartnerAttachEvidenceResult> =>
    apiFetch<PartnerAttachEvidenceResult>(`/partner-verification/leads/${leadId}/evidence`, {
      method: 'POST',
      body,
    }),
};

/**
 * Phase D4 — D4.6: PartnerReconciliation client.
 *
 * Pure derived view over the partner snapshots + CRM rows. Read +
 * CSV export gated on `partner.reconciliation.read`; promoting a
 * discrepancy into the TL Review Queue gated on
 * `partner.reconciliation.resolve`.
 */
export const partnerReconciliationApi = {
  list: (
    query: {
      partnerSourceId?: string;
      companyId?: string;
      countryId?: string;
      category?: ReconciliationCategory;
      limit?: number;
    } = {},
  ): Promise<ReconciliationResult> =>
    apiFetch<ReconciliationResult>('/partner/reconciliation', { query }),
  /** Returns the absolute URL to the CSV endpoint with current
   *  filters as query params — the frontend uses an `<a download>`
   *  to trigger the browser's native CSV download flow. */
  exportCsvUrl: (
    query: {
      partnerSourceId?: string;
      companyId?: string;
      countryId?: string;
      category?: ReconciliationCategory;
    } = {},
  ): string => {
    const params = new URLSearchParams();
    if (query.partnerSourceId) params.set('partnerSourceId', query.partnerSourceId);
    if (query.companyId) params.set('companyId', query.companyId);
    if (query.countryId) params.set('countryId', query.countryId);
    if (query.category) params.set('category', query.category);
    const qs = params.toString();
    return `${API_BASE_URL}${API_VERSION_PREFIX}/partner/reconciliation/export.csv${qs ? `?${qs}` : ''}`;
  },
  openReview: (input: ReconciliationOpenReviewInput): Promise<ReconciliationOpenReviewResult> =>
    apiFetch<ReconciliationOpenReviewResult>(`/partner/reconciliation/open-review`, {
      method: 'POST',
      body: input,
    }),
};

/**
 * Phase D4 — D4.7: PartnerMilestoneConfigs admin client +
 * progress + commission CSV exports.
 */
export const partnerMilestoneConfigsApi = {
  list: (
    query: {
      partnerSourceId?: string;
      isActive?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<MilestoneConfigsListResponse> =>
    apiFetch<MilestoneConfigsListResponse>('/partner-milestone-configs', { query }),
  get: (id: string): Promise<MilestoneConfigRow> =>
    apiFetch<MilestoneConfigRow>(`/partner-milestone-configs/${id}`),
  create: (body: CreateMilestoneConfigInput): Promise<MilestoneConfigRow> =>
    apiFetch<MilestoneConfigRow>('/partner-milestone-configs', { method: 'POST', body }),
  update: (id: string, body: UpdateMilestoneConfigInput): Promise<MilestoneConfigRow> =>
    apiFetch<MilestoneConfigRow>(`/partner-milestone-configs/${id}`, {
      method: 'PATCH',
      body,
    }),
  disable: (id: string): Promise<MilestoneConfigRow> =>
    apiFetch<MilestoneConfigRow>(`/partner-milestone-configs/${id}`, { method: 'DELETE' }),
};

export const partnerMilestoneProgressApi = {
  forLead: (leadId: string): Promise<LeadMilestoneProgressResult> =>
    apiFetch<LeadMilestoneProgressResult>(`/partner/milestones/leads/${leadId}`),
  /** Absolute URL for the commission CSV exports. Frontend uses
   *  an `<a download>` to trigger the browser's native flow. */
  progressCsvUrl: (query: { partnerSourceId?: string } = {}): string => {
    const params = new URLSearchParams();
    if (query.partnerSourceId) params.set('partnerSourceId', query.partnerSourceId);
    const qs = params.toString();
    return `${API_BASE_URL}${API_VERSION_PREFIX}/partner/reports/commission-progress.csv${
      qs ? `?${qs}` : ''
    }`;
  },
  riskCsvUrl: (query: { partnerSourceId?: string } = {}): string => {
    const params = new URLSearchParams();
    if (query.partnerSourceId) params.set('partnerSourceId', query.partnerSourceId);
    const qs = params.toString();
    return `${API_BASE_URL}${API_VERSION_PREFIX}/partner/reports/commission-risk.csv${
      qs ? `?${qs}` : ''
    }`;
  },
};

/**
 * Phase D4 — D4.3: PartnerSnapshot read-only client.
 */
export const partnerSnapshotsApi = {
  list: (
    query: {
      partnerSourceId?: string;
      status?: string;
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<PartnerSnapshotsListResponse> =>
    apiFetch<PartnerSnapshotsListResponse>('/partner-snapshots', { query }),
  get: (id: string): Promise<PartnerSnapshotRow> =>
    apiFetch<PartnerSnapshotRow>(`/partner-snapshots/${id}`),
  records: (
    id: string,
    query: { limit?: number; offset?: number } = {},
  ): Promise<PartnerSnapshotRecordsResponse> =>
    apiFetch<PartnerSnapshotRecordsResponse>(`/partner-snapshots/${id}/records`, { query }),
};

export const partnerMappingsApi = {
  list: (sourceId: string): Promise<PartnerMappingRow[]> =>
    apiFetch<PartnerMappingRow[]>(`/partner-sources/${sourceId}/mappings`),
  readiness: (sourceId: string): Promise<PartnerMappingReadiness> =>
    apiFetch<PartnerMappingReadiness>(`/partner-sources/${sourceId}/mappings/readiness`),
  create: (sourceId: string, body: CreatePartnerMappingInput): Promise<PartnerMappingRow> =>
    apiFetch<PartnerMappingRow>(`/partner-sources/${sourceId}/mappings`, {
      method: 'POST',
      body,
    }),
  update: (
    sourceId: string,
    mappingId: string,
    body: UpdatePartnerMappingInput,
  ): Promise<PartnerMappingRow> =>
    apiFetch<PartnerMappingRow>(`/partner-sources/${sourceId}/mappings/${mappingId}`, {
      method: 'PATCH',
      body,
    }),
  remove: (sourceId: string, mappingId: string): Promise<void> =>
    apiFetch<void>(`/partner-sources/${sourceId}/mappings/${mappingId}`, {
      method: 'DELETE',
    }),
};

// ───────────────────────────────────────────────────────────────────────
// Phase A — A6: per-tenant lost-reason catalogue.
//
// Two access tiers: agents read the active list via /lost-reasons
// (used by the lost-stage modal); admins manage via /admin/lost-reasons.
// ───────────────────────────────────────────────────────────────────────

export interface CreateLostReasonInput {
  code: string;
  labelEn: string;
  labelAr: string;
  isActive?: boolean;
  displayOrder?: number;
}

export type UpdateLostReasonInput = Partial<
  Pick<CreateLostReasonInput, 'labelEn' | 'labelAr' | 'isActive' | 'displayOrder'>
>;

export const lostReasonsApi = {
  /** Active reasons in display order — for the lost-stage agent picker. */
  listActive: (): Promise<LostReason[]> => apiFetch<LostReason[]>('/lost-reasons'),
  /** All reasons (admin) — includes inactive. */
  listAll: (): Promise<LostReason[]> => apiFetch<LostReason[]>('/admin/lost-reasons'),
  create: (input: CreateLostReasonInput): Promise<LostReason> =>
    apiFetch<LostReason>('/admin/lost-reasons', { method: 'POST', body: input }),
  update: (id: string, input: UpdateLostReasonInput): Promise<LostReason> =>
    apiFetch<LostReason>(`/admin/lost-reasons/${id}`, { method: 'PATCH', body: input }),
};

// ───────────────────────────────────────────────────────────────────────
// Distribution Engine (Phase 1A — A8)
//
// Admin-side surface for the rule engine that decides which agent a
// lead is routed to. Three flat resources mirror the API:
//   - rules       → CRUD over distribution_rules (priority order)
//   - capacities  → upsert per-user capacity row (max active leads,
//                   weight, availability, OOF, working hours)
//   - logs        → read-only routing decisions (audit trail)
//
// `targetUserId` is REQUIRED when strategy='specific_user' and
// FORBIDDEN otherwise — Zod enforces this server-side; the form layer
// mirrors the same invariant for UX (PATCH re-validates against the
// merged shape).
// ───────────────────────────────────────────────────────────────────────

export interface CreateDistributionRuleInput {
  name: string;
  isActive?: boolean;
  /** Lower = higher precedence; default 100. Server clamps to [1, 1000]. */
  priority?: number;
  source?: LeadSource | null;
  companyId?: string | null;
  countryId?: string | null;
  targetTeamId?: string | null;
  strategy: DistributionStrategyName;
  /** Required when `strategy === 'specific_user'`. */
  targetUserId?: string | null;
}

export type UpdateDistributionRuleInput = Partial<CreateDistributionRuleInput>;

export interface UpsertAgentCapacityInput {
  weight?: number;
  isAvailable?: boolean;
  /** ISO datetime; pass `null` to clear the OOF window. */
  outOfOfficeUntil?: string | null;
  /** `null` = no cap. */
  maxActiveLeads?: number | null;
  workingHours?: Record<string, { start: string; end: string }> | null;
}

export interface ListRoutingLogsQuery {
  leadId?: string;
  /** ISO datetime — return only logs decided at or after this point. */
  from?: string;
  /** Default 50, max 200. */
  limit?: number;
}

export const distributionApi = {
  rules: {
    list: (): Promise<DistributionRuleRow[]> =>
      apiFetch<DistributionRuleRow[]>('/distribution/rules'),
    create: (input: CreateDistributionRuleInput): Promise<DistributionRuleRow> =>
      apiFetch<DistributionRuleRow>('/distribution/rules', { method: 'POST', body: input }),
    update: (id: string, input: UpdateDistributionRuleInput): Promise<DistributionRuleRow> =>
      apiFetch<DistributionRuleRow>(`/distribution/rules/${id}`, {
        method: 'PATCH',
        body: input,
      }),
    remove: (id: string): Promise<void> =>
      apiFetch<void>(`/distribution/rules/${id}`, { method: 'DELETE' }),
  },
  capacities: {
    list: (): Promise<AgentCapacityRow[]> =>
      apiFetch<AgentCapacityRow[]>('/distribution/capacities'),
    upsert: (userId: string, input: UpsertAgentCapacityInput): Promise<AgentCapacityRow> =>
      apiFetch<AgentCapacityRow>(`/distribution/capacities/${userId}`, {
        method: 'PUT',
        body: input,
      }),
  },
  logs: {
    list: (query: ListRoutingLogsQuery = {}): Promise<LeadRoutingLogRow[]> =>
      apiFetch<LeadRoutingLogRow[]>('/distribution/logs', {
        query: {
          ...(query.leadId !== undefined && { leadId: query.leadId }),
          ...(query.from !== undefined && { from: query.from }),
          ...(query.limit !== undefined && { limit: query.limit }),
        },
      }),
  },
};
