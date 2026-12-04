'use strict';
/**
 * OpenAI-compatible stateless brain (OpenAI, Groq, Google Gemini).
 *
 * Stateless by design. Each request carries its own context block (the brief and
 * the recent transcript), so there is no session to keep warm and nothing to
 * resynchronise after an error.
 */

const DEFAULT_MODEL = 'gpt-4o-mini';   // fast + cheap; latency matters more than depth here
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

const PROVIDERS = {
  openai: { label: 'OpenAI', endpoint: ENDPOINT, defaultModel: DEFAULT_MODEL, fallbacks: [] },
  groq: {
    label: 'Groq',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'openai/gpt-oss-20b',
    fallbacks: ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b'],
  },
  gemini: {
    label: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    defaultModel: 'gemini-3.5-flash-lite',
    fallbacks: ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'],
  },
};

class OpenAIEngine {
  constructor(settings = {}, log = () => {}) {
    const p = (settings.provider || 'openai').toLowerCase();
    const cfg = PROVIDERS[p] || PROVIDERS.openai;
    this.provider = p;
    this.label = cfg.label;
    this.fallbacks = cfg.fallbacks || [];
    this.endpoint = (settings.openaiEndpoint || '').trim() || cfg.endpoint;
    this.apiKey = (settings.openaiKey || '').trim();
    this.model = settings.openaiModel || cfg.defaultModel;
    this.log = log;
    this.system = '';
    this._abort = null;
  }

  get configured() {
    return !!this.apiKey;
  }

  setSystem(system) {
    this.system = system || '';
  }

  /** Cancel an in-flight answer -- used when a newer question arrives. */
  abort() {
    if (this._abort) {
      try { this._abort.abort(); } catch { /* already gone */ }
      this._abort = null;
    }
  }

  /**
   * Stream one completion.
   * onDelta(chunk, full) is called as text arrives; resolves with the full text.
   */
  async send(userText, onDelta, opts = {}) {
    if (!this.configured) {
      throw new Error(`No ${this.label} API key set. Add one in Dashboard - Settings.`);
    }

    this.abort();
    const controller = new AbortController();
    this._abort = controller;

    const candidates = this.fallbacks.length
      ? [...new Set([this.model, ...this.fallbacks])]
      : [this.model];

    let lastErr = null;
    for (let idx = 0; idx < candidates.length; idx++) {
      const model = candidates[idx];
      const hasMore = idx < candidates.length - 1;
      const body = {
        model,
        stream: true,
        temperature: opts.temperature != null ? opts.temperature : 0.4,
        max_tokens: opts.maxTokens || 400,
        messages: [
          ...(this.system ? [{ role: 'system', content: this.system }] : []),
          { role: 'user', content: userText },
        ],
      };

      let res;
      try {
        res = await fetch(this.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + this.apiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (e) {
        this._abort = null;
        if (e.name === 'AbortError') return '';
        throw new Error(`Could not reach ${this.label}: ` + (e.message || e));
      }

      if (!res.ok) {
        let detail = '';
        try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
        if (res.status === 401) {
          this._abort = null;
          throw new Error(`${this.label} rejected the API key (401). Check it in Settings.`);
        }
        const retryable = hasMore && [404, 429, 500, 502, 503].includes(res.status);
        if (retryable && !controller.signal.aborted) {
          this.log(`[${this.label}] ${model} returned ${res.status}, trying fallback`);
          lastErr = `${this.label} request failed (${res.status}). ${detail}`;
          continue;
        }
        this._abort = null;
        if (res.status === 429) throw new Error(`${this.label} rate limit or no credit (429). ` + detail);
        throw new Error(`${this.label} request failed (` + res.status + '). ' + detail);
      }

      // Server-sent events: "data: {json}\n\n", terminated by "data: [DONE]".
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let nl;
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith('data:')) continue;

            const payload = line.slice(5).trim();
            if (payload === '[DONE]') { buffer = ''; break; }

            try {
              const j = JSON.parse(payload);
              const piece = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
              if (piece) {
                full += piece;
                if (onDelta) onDelta(piece, full);
              }
            } catch {
              // A partial JSON chunk split across reads; the next loop completes it.
            }
          }
        }
      } catch (e) {
        if (e.name !== 'AbortError') {
          this._abort = null;
          throw e;
        }
      } finally {
        this._abort = null;
      }

      return full.trim();
    }

    this._abort = null;
    throw new Error(lastErr || `${this.label} request failed.`);
  }
}

module.exports = { OpenAIEngine, DEFAULT_MODEL };
