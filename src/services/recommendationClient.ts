export interface EntrySyncPayload {
  entry_id?: string;
  participant_id: string;
  event_id: string;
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

  private buildInternalHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const secret = process.env.INTERNAL_SERVICE_SECRET?.trim();
    if (secret) {
      headers['X-Service-Secret'] = secret;
    }
    return headers;
  }

  private async postJson<T>(
    path: string,
    body?: unknown,
    timeoutMs = 5000
  ): Promise<T | null> {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      return null;
    }

    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: this.buildInternalHeaders(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Recommendation service HTTP ${res.status}: ${errText}`);
    }

    return (await res.json()) as T;
  }

  async notifyEntryCreated(payload: EntrySyncPayload): Promise<void> {
    if (!this.isSyncEnabled()) {
      return;
    }
    try {
      await this.postJson('/api/profiles/entries', payload, 5000);
    } catch (error) {
      console.warn('Recommendation sync (notifyEntryCreated) failed:', error);
    }
  }

  async notifyParticipantRecompute(participantId: string): Promise<void> {
    if (!this.isSyncEnabled()) {
      return;
    }
    try {
      await this.postJson(
        `/api/profiles/participants/${encodeURIComponent(participantId)}/recompute`,
        undefined,
        5000
      );
    } catch (error) {
      console.warn('Recommendation sync (notifyParticipantRecompute) failed:', error);
    }
  }

  async classifyEvent(
    eventId: string,
    force = false
  ): Promise<EventClassifyResult | null> {
    if (!this.isSyncEnabled()) {
      return null;
    }
    try {
      return await this.postJson<EventClassifyResult>(
        `/api/events/${encodeURIComponent(eventId)}/classify?force=${force}`,
        undefined,
        10000
      );
    } catch (error) {
      console.warn('Recommendation sync (classifyEvent) failed:', error);
      return null;
    }
  }
}

export const recommendationClient = new RecommendationClient();
