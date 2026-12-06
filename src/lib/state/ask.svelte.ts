/**
 * Ask mode's state: the API keys and chosen models (kept in this device's local storage, never in a notebook,
 * export or log), and the conversation (kept in memory until the app closes or the user starts a new one).
 */
import { ask, defaultModel, listModels, type ChatTurn, type ModelInfo, type Provider } from '../ai/providers';
import { SYSTEM_PROMPT } from '../ai/answer';
import { describeTake, takeSummary, type Take } from '../ai/played';

const STORE = 'earbud.ai.v1';

interface AiSettings {
  provider: Provider;
  keys: Partial<Record<Provider, string>>;
  models: Partial<Record<Provider, string>>;
}

const DEFAULTS: AiSettings = { provider: 'anthropic', keys: {}, models: {} };

function load(): AiSettings {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<AiSettings>;
      return { ...DEFAULTS, ...saved, keys: { ...saved.keys }, models: { ...saved.models } };
    }
  } catch {
    // storage unavailable
  }
  return { ...DEFAULTS, keys: {}, models: {} };
}

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  /** What the user typed, or the model's answer. */
  text: string;
  /** A take attached to a user message: the chip's line, and the text sent to the model. */
  played?: { summary: string; detail: string };
  error?: boolean;
}

/** Turns sent with each question (older ones are left out). */
const HISTORY = 24;

let nextId = 1;

class AskState {
  settings = $state<AiSettings>(load());
  /** Models offered for each provider, once its key has been checked. */
  models = $state<Partial<Record<Provider, ModelInfo[]>>>({});
  checking = $state<Provider | null>(null);
  keyProblem = $state<string | null>(null);

  messages = $state<ChatMessage[]>([]);
  waiting = $state(false);
  private controller: AbortController | null = null;

  /** The provider and model questions go to, when a key is set. */
  get active(): { provider: Provider; key: string; model: string } | null {
    const provider = this.settings.provider;
    const key = this.settings.keys[provider];
    const model = this.settings.models[provider];
    return key && model ? { provider, key, model } : null;
  }

  private save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(this.settings));
    } catch {
      // storage unavailable
    }
  }

  setProvider(provider: Provider) {
    this.settings.provider = provider;
    this.keyProblem = null;
    this.save();
  }

  /** Checks a key by listing its models; saves it (and a default model) when it works. */
  async setKey(provider: Provider, key: string): Promise<boolean> {
    const trimmed = key.trim();
    if (!trimmed) return false;
    this.checking = provider;
    this.keyProblem = null;
    try {
      const models = await listModels(provider, trimmed);
      if (models.length === 0) throw new Error('This key has no models to chat with.');
      this.models[provider] = models;
      this.settings.keys[provider] = trimmed;
      const current = this.settings.models[provider];
      if (!current || !models.some((m) => m.id === current)) this.settings.models[provider] = defaultModel(provider, models) ?? undefined;
      this.save();
      return true;
    } catch (e) {
      this.keyProblem = e instanceof Error ? e.message : String(e);
      return false;
    } finally {
      this.checking = null;
    }
  }

  /** The model list for a saved key (fetched once per session). */
  async refreshModels(provider: Provider) {
    const key = this.settings.keys[provider];
    if (!key || this.models[provider]) return;
    try {
      this.models[provider] = await listModels(provider, key);
    } catch (e) {
      this.keyProblem = e instanceof Error ? e.message : String(e);
    }
  }

  removeKey(provider: Provider) {
    delete this.settings.keys[provider];
    delete this.settings.models[provider];
    delete this.models[provider];
    this.keyProblem = null;
    this.save();
  }

  setModel(provider: Provider, model: string) {
    this.settings.models[provider] = model;
    this.save();
  }

  /** Sends a question (with a take, if one is attached) and adds the answer. */
  async send(text: string, take: Take | null) {
    const active = this.active;
    const question = text.trim();
    if (!active || this.waiting || (!question && !take)) return;
    this.messages.push({
      id: nextId++,
      role: 'user',
      text: question,
      played: take ? { summary: takeSummary(take), detail: describeTake(take) } : undefined,
    });
    const turns: ChatTurn[] = this.messages
      .filter((m) => !m.error)
      .slice(-HISTORY)
      .map((m) => ({
        role: m.role,
        content: m.role === 'user' ? [m.played?.detail, m.text || (m.played ? 'What am I playing?' : '')].filter(Boolean).join('\n\n') : m.text,
      }));
    // Both providers want the conversation to start with the user.
    while (turns.length && turns[0].role !== 'user') turns.shift();
    this.waiting = true;
    const controller = new AbortController();
    this.controller = controller;
    try {
      const answer = await ask({ ...active, system: SYSTEM_PROMPT, messages: turns, signal: controller.signal });
      if (controller.signal.aborted) return;
      this.messages.push({ id: nextId++, role: 'assistant', text: answer.trim() || '(No answer.)' });
    } catch (e) {
      if (controller.signal.aborted) return;
      this.messages.push({ id: nextId++, role: 'assistant', text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      if (this.controller === controller) {
        this.controller = null;
        this.waiting = false;
      }
    }
  }

  cancel() {
    this.controller?.abort();
    this.controller = null;
    this.waiting = false;
  }

  clear() {
    this.cancel();
    this.messages = [];
  }
}

export const askState = new AskState();
