import { describe, expect, it, vi } from 'vitest';
import { ask, defaultModel, isOpenAiChatModel, listModels } from './providers';

function reply(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

describe('listModels', () => {
  it('lists Anthropic models with the browser-access headers', async () => {
    const fetchFn = reply({ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }, { id: 'claude-haiku-5-5' }] });
    const models = await listModels('anthropic', 'sk-ant-test', fetchFn as unknown as typeof fetch);
    expect(models).toEqual([
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
    ]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('api.anthropic.com/v1/models');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-test');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
  });

  it('keeps only OpenAI chat models, newest first', async () => {
    const fetchFn = reply({
      data: [
        { id: 'gpt-4o', created: 1 },
        { id: 'text-embedding-3-small', created: 5 },
        { id: 'gpt-4o-realtime-preview', created: 4 },
        { id: 'o3', created: 3 },
      ],
    });
    const models = await listModels('openai', 'sk-test', fetchFn as unknown as typeof fetch);
    expect(models.map((m) => m.id)).toEqual(['o3', 'gpt-4o']);
  });

  it('says when the key is refused', async () => {
    const fetchFn = reply({ error: { message: 'invalid x-api-key' } }, 401);
    await expect(listModels('anthropic', 'bad', fetchFn as unknown as typeof fetch)).rejects.toThrow('did not accept the API key');
  });
});

describe('defaultModel', () => {
  it('prefers the preferred model, else the first', () => {
    expect(defaultModel('anthropic', [{ id: 'a', label: 'a' }, { id: 'claude-opus-5-5', label: '' }])).toBe('claude-opus-5-5');
    expect(defaultModel('openai', [{ id: 'o3', label: 'o3' }])).toBe('o3');
    expect(defaultModel('openai', [])).toBeNull();
  });
});

describe('isOpenAiChatModel', () => {
  it('filters', () => {
    expect(isOpenAiChatModel('gpt-4.1-mini')).toBe(true);
    expect(isOpenAiChatModel('o4-mini')).toBe(true);
    expect(isOpenAiChatModel('dall-e-3')).toBe(false);
    expect(isOpenAiChatModel('gpt-4o-mini-tts')).toBe(false);
  });
});

describe('ask', () => {
  it('sends the system prompt and conversation to Anthropic and returns the text blocks', async () => {
    const fetchFn = reply({ content: [{ type: 'thinking', thinking: '…' }, { type: 'text', text: 'Play ' }, { type: 'text', text: 'C E G.' }] });
    const answer = await ask(
      { provider: 'anthropic', key: 'k', model: 'claude-opus-5-5', system: 'S', messages: [{ role: 'user', content: 'Hi' }] },
      fetchFn as unknown as typeof fetch,
    );
    expect(answer).toBe('Play C E G.');
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ model: 'claude-opus-5-5', system: 'S', messages: [{ role: 'user', content: 'Hi' }] });
  });

  it('puts the system prompt first for OpenAI', async () => {
    const fetchFn = reply({ choices: [{ message: { content: 'Hello' } }] });
    const answer = await ask({ provider: 'openai', key: 'k', model: 'gpt-4o', system: 'S', messages: [{ role: 'user', content: 'Hi' }] }, fetchFn as unknown as typeof fetch);
    expect(answer).toBe('Hello');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('api.openai.com/v1/chat/completions');
    expect(JSON.parse(init.body as string).messages[0]).toEqual({ role: 'system', content: 'S' });
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer k');
  });

  it('reports the provider error', async () => {
    const fetchFn = reply({ error: { message: 'model not found' } }, 404);
    await expect(
      ask({ provider: 'openai', key: 'k', model: 'x', system: 'S', messages: [] }, fetchFn as unknown as typeof fetch),
    ).rejects.toThrow('OpenAI answered 404: model not found');
  });
});
