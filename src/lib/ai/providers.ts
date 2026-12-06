/**
 * Talking to a language model for Ask mode, straight from the app with the user's own API key: OpenAI or
 * Anthropic. Only plain `fetch` is used (no SDK), so both providers look the same to the rest of the app. The key
 * goes in the request's headers to the provider and nowhere else; nothing here logs it.
 */

export type Provider = 'anthropic' | 'openai';

export const PROVIDERS: { value: Provider; label: string; keyHint: string; keysUrl: string }[] = [
  { value: 'anthropic', label: 'Anthropic', keyHint: 'sk-ant-…', keysUrl: 'https://console.anthropic.com/settings/keys' },
  { value: 'openai', label: 'OpenAI', keyHint: 'sk-…', keysUrl: 'https://platform.openai.com/api-keys' },
];

/** Picked first when the provider offers it. */
export const PREFERRED_MODEL: Record<Provider, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-5',
};

export interface ModelInfo {
  id: string;
  label: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AskRequest {
  provider: Provider;
  key: string;
  model: string;
  system: string;
  messages: ChatTurn[];
  signal?: AbortSignal;
}

type Fetch = typeof fetch;

const ANTHROPIC = 'https://api.anthropic.com/v1';
const OPENAI = 'https://api.openai.com/v1';

function anthropicHeaders(key: string): Record<string, string> {
  return {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    // Calls come from the app's web view; Anthropic asks for this header to allow them.
    'anthropic-dangerous-direct-browser-access': 'true',
    'content-type': 'application/json',
  };
}

function openaiHeaders(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
}

/** The provider's own error message, or the HTTP status. */
async function failure(response: Response, provider: Provider): Promise<Error> {
  let detail = '';
  try {
    const body = (await response.json()) as { error?: { message?: string } | string };
    detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? '');
  } catch {
    // not JSON
  }
  const name = provider === 'anthropic' ? 'Anthropic' : 'OpenAI';
  if (response.status === 401) return new Error(`${name} did not accept the API key.`);
  return new Error(`${name} answered ${response.status}${detail ? `: ${detail}` : ''}`);
}

/** OpenAI lists every model; only those that chat in text are useful here. */
export function isOpenAiChatModel(id: string): boolean {
  if (!/^(gpt-|o\d|chatgpt-)/.test(id)) return false;
  return !/(audio|realtime|tts|transcribe|image|search|embedding|instruct|moderation|codex|computer)/.test(id);
}

/** The models this key may use, newest first. Also checks the key. */
export async function listModels(provider: Provider, key: string, fetchFn: Fetch = fetch): Promise<ModelInfo[]> {
  if (provider === 'anthropic') {
    const response = await fetchFn(`${ANTHROPIC}/models?limit=1000`, { headers: anthropicHeaders(key) });
    if (!response.ok) throw await failure(response, provider);
    const body = (await response.json()) as { data?: { id: string; display_name?: string }[] };
    return (body.data ?? []).map((m) => ({ id: m.id, label: m.display_name || m.id }));
  }
  const response = await fetchFn(`${OPENAI}/models`, { headers: openaiHeaders(key) });
  if (!response.ok) throw await failure(response, provider);
  const body = (await response.json()) as { data?: { id: string; created?: number }[] };
  return (body.data ?? [])
    .filter((m) => isOpenAiChatModel(m.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
    .map((m) => ({ id: m.id, label: m.id }));
}

/** The model to select by default: the preferred one if offered, else the newest. */
export function defaultModel(provider: Provider, models: ModelInfo[]): string | null {
  return models.find((m) => m.id === PREFERRED_MODEL[provider])?.id ?? models[0]?.id ?? null;
}

/** One answer from the model, as text. */
export async function ask(request: AskRequest, fetchFn: Fetch = fetch): Promise<string> {
  const { provider, key, model, system, messages, signal } = request;
  if (provider === 'anthropic') {
    const response = await fetchFn(`${ANTHROPIC}/messages`, {
      method: 'POST',
      headers: anthropicHeaders(key),
      body: JSON.stringify({ model, max_tokens: 8000, system, messages }),
      signal,
    });
    if (!response.ok) throw await failure(response, provider);
    const body = (await response.json()) as { content?: { type: string; text?: string }[]; stop_reason?: string };
    const text = (body.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('');
    if (!text && body.stop_reason === 'refusal') throw new Error('The model declined to answer.');
    return text;
  }
  const response = await fetchFn(`${OPENAI}/chat/completions`, {
    method: 'POST',
    headers: openaiHeaders(key),
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...messages] }),
    signal,
  });
  if (!response.ok) throw await failure(response, provider);
  const body = (await response.json()) as { choices?: { message?: { content?: string | null; refusal?: string | null } }[] };
  const message = body.choices?.[0]?.message;
  if (!message?.content && message?.refusal) throw new Error(message.refusal);
  return message?.content ?? '';
}
