export interface EntrySyncPayload {
  entry_id?: string;
  participant_id: string;
  event_id: string;
  tenant_id?: string;
  entry_time?: string;
}

export interface EventClassifyResult {
  event_id: string;
  category_key: string;
  display_name?: string | null;
  time_bucket: string;
  confidence: number;
  reasoning: string;
}

export interface CategoryDefinition {
  key: string;
  display_name: string;
  description: string;
  icon?: string | null;
  is_active?: boolean;
}

export interface ParticipantRecommendation {
  participant_id: string;
  participant_name: string;
  phone?: string | null;
  city?: string | null;
  group_type?: string | null;
  score: number;
  reasoning: string;
  breakdown: Record<string, unknown>;
}

export interface BackfillResult {
  status: string;
  participants_updated: number;
}

export class RecommendationServiceError extends Error {
  status: number;
  isUnavailable: boolean;

  constructor(message: string, status = 503, isUnavailable = false) {
    super(message);
    this.name = 'RecommendationServiceError';
    this.status = status;
    this.isUnavailable = isUnavailable;
  }
}

class RecommendationClient {
  private getBaseUrl(): string | null {
    const raw = process.env.RECOMMENDATION_SERVICE_URL?.trim();
    return raw ? raw.replace(/\/+$/, '') : null;
  }

  private isSyncEnabled(): boolean {
    if (
      process.env.NODE_ENV === 'test' &&
      process.env.RECOMMENDATION_SYNC_ENABLED !== 'true'
    ) {
      return false;
    }
    if (process.env.RECOMMENDATION_SYNC_ENABLED === 'false') {
      return false;
    }
    return Boolean(this.getBaseUrl());
  }

  private getDefaultTimeoutMs(): number {
    const parsed = Number(process.env.RECOMMENDATION_TIMEOUT_MS);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 30000;
  }

  private buildHeaders(authHeader?: string): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const secret = process.env.INTERNAL_SERVICE_SECRET?.trim();
    if (secret) {
      headers['X-Service-Secret'] = secret;
    }
    if (authHeader) {
      headers['Authorization'] = authHeader;
    }
    return headers;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; timeoutMs?: number; authHeader?: string } = {}
  ): Promise<T> {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      throw new RecommendationServiceError(
        'RECOMMENDATION_SERVICE_URL is not configured',
        503,
        true
      );
    }

    const timeoutMs = options.timeoutMs ?? this.getDefaultTimeoutMs();
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: this.buildHeaders(options.authHeader),
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: any) {
      throw new RecommendationServiceError(
        error?.message || 'Recommendation service unreachable',
        503,
        true
      );
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let detail = errText;
      try {
        const parsed = JSON.parse(errText);
        if (parsed?.detail) detail = String(parsed.detail);
      } catch {
        // keep raw text
      }
      throw new RecommendationServiceError(
        detail || `Recommendation service HTTP ${res.status}`,
        res.status,
        res.status >= 500
      );
    }

    return (await res.json()) as T;
  }

  async notifyEntryCreated(payload: EntrySyncPayload): Promise<void> {
    if (!this.isSyncEnabled()) {
      return;
    }
    try {
      await this.requestJson('POST', '/api/profiles/entries', {
        body: payload,
        timeoutMs: 5000,
      });
    } catch (error) {
      console.warn('Recommendation sync (notifyEntryCreated) failed:', error);
    }
  }

  async notifyParticipantRecompute(
    participantId: string,
    tenantId?: string
  ): Promise<void> {
    if (!this.isSyncEnabled()) {
      return;
    }
    try {
      const qs = tenantId ? `?tenant_id=${encodeURIComponent(tenantId)}` : '';
      await this.requestJson(
        'POST',
        `/api/profiles/participants/${encodeURIComponent(participantId)}/recompute${qs}`,
        { timeoutMs: 5000 }
      );
    } catch (error) {
      console.warn('Recommendation sync (notifyParticipantRecompute) failed:', error);
    }
  }

  async classifyEvent(
    eventId: string,
    force = false,
    tenantId?: string
  ): Promise<EventClassifyResult | null> {
    if (!this.isSyncEnabled()) {
      return null;
    }
    try {
      return await this.classifyEventStrict(eventId, force, tenantId);
    } catch (error) {
      console.warn('Recommendation sync (classifyEvent) failed:', error);
      return null;
    }
  }

  async classifyEventStrict(
    eventId: string,
    force = false,
    tenantId?: string
  ): Promise<EventClassifyResult> {
    const query = new URLSearchParams({ force: String(force) });
    if (tenantId) {
      query.set('tenant_id', tenantId);
    }
    return this.requestJson<EventClassifyResult>(
      'POST',
      `/api/events/${encodeURIComponent(eventId)}/classify?${query.toString()}`,
      { timeoutMs: 75000 }
    );
  }

  async getCategories(groupId = 'default'): Promise<CategoryDefinition[]> {
    return this.requestJson<CategoryDefinition[]>(
      'GET',
      `/api/tenants/${encodeURIComponent(groupId)}/categories`,
      { timeoutMs: 10000 }
    );
  }

  async getEventRecommendations(
    eventId: string,
    params: {
      top_k?: number;
      group_type?: string;
      exclude_checked_in?: boolean;
      tenant_id?: string;
    } = {},
    authHeader?: string
  ): Promise<ParticipantRecommendation[]> {
    const query = new URLSearchParams();
    if (params.top_k !== undefined) {
      query.set('top_k', String(params.top_k));
    }
    if (params.group_type) {
      query.set('group_type', params.group_type);
    }
    if (params.exclude_checked_in !== undefined) {
      query.set('exclude_checked_in', String(params.exclude_checked_in));
    }
    if (params.tenant_id) {
      query.set('tenant_id', params.tenant_id);
    }
    const qs = query.toString();
    const path = `/api/recommendations/events/${encodeURIComponent(eventId)}${qs ? `?${qs}` : ''}`;

    return this.requestJson<ParticipantRecommendation[]>('POST', path, {
      authHeader,
      timeoutMs: this.getDefaultTimeoutMs(),
    });
  }

  async triggerBackfill(
    groupId?: string,
    authHeader?: string
  ): Promise<BackfillResult> {
    const qs = groupId ? `?group_id=${encodeURIComponent(groupId)}` : '';
    return this.requestJson<BackfillResult>(
      'POST',
      `/api/profiles/backfill${qs}`,
      {
        authHeader,
        timeoutMs: Math.max(this.getDefaultTimeoutMs(), 60000),
      }
    );
  }
}

export const recommendationClient = new RecommendationClient();
