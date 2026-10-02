import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Ảnh kết quả tải qua safeFetchBuffer → mock để không gọi mạng thật.
vi.mock('../src/lib/security/safe-fetch', () => ({
  safeFetch: vi.fn(),
  safeFetchBuffer: vi.fn(async () => ({ buffer: Buffer.from('PNGDATA'), contentType: 'image/png' })),
}));
import { safeFetchBuffer } from '../src/lib/security/safe-fetch';
import {
  KIE_DEFAULT_IMAGE_MODEL,
  kieAspectRatio,
  kieChat,
  kieCredits,
  kieGenerateImage,
  parseGeminiChunks,
} from '../src/lib/ai/kie';

const fetchMock = vi.fn();

function res(body: unknown, status = 200): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text } as unknown as Response;
}

function call(i: number): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[i] as [string, RequestInit];
  return { url, init, body: init.body ? JSON.parse(init.body as string) : {} };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('kieChat - GPT', () => {
  it('gọi /{model}/v1/chat/completions, Bearer, reasoning low; đọc choices + usage', async () => {
    fetchMock.mockResolvedValue(
      res({ choices: [{ message: { content: 'xin chào' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
    );
    const r = await kieChat('k123', 'gpt-5-2', { system: 'SYS', prompt: 'P' });
    const { url, init, body } = call(0);
    expect(url).toBe('https://api.kie.ai/gpt-5-2/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k123');
    expect(body.reasoning_effort).toBe('low');
    expect(body.messages).toEqual([
      { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
      { role: 'user', content: [{ type: 'text', text: 'P' }] },
    ]);
    expect(r).toEqual({ text: 'xin chào', inTokens: 10, outTokens: 5 });
  });

  it('HTTP 200 nhưng body code 401 → ném lỗi có mã 401', async () => {
    fetchMock.mockResolvedValue(res({ code: 401, msg: 'You do not have access permissions' }));
    await expect(kieChat('bad', 'gpt-5-2', { system: 's', prompt: 'p' })).rejects.toThrow(/kie 401/);
  });
});

describe('kieChat - Gemini', () => {
  it('gọi streamGenerateContent với stream:false, gộp system vào user, thinking low', async () => {
    fetchMock.mockResolvedValue(
      res({
        candidates: [{ content: { parts: [{ text: 'nghĩ', thought: true }, { text: 'Kết quả' }] } }],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, thoughtsTokenCount: 4 },
        credits_consumed: 0.01,
      }),
    );
    const r = await kieChat('k', 'gemini-3-5-flash', { system: 'SYS', prompt: 'P' });
    const { url, body } = call(0);
    expect(url).toBe('https://api.kie.ai/gemini/v1/models/gemini-3-5-flash:streamGenerateContent');
    expect(body.stream).toBe(false);
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'SYS\n\nP' }] }]);
    expect(body.generationConfig).toEqual({ thinkingConfig: { includeThoughts: false, thinkingLevel: 'low' } });
    expect(r).toEqual({ text: 'Kết quả', inTokens: 20, outTokens: 12 });
  });

  it('parseGeminiChunks đọc được cả mảng chunk lẫn SSE', () => {
    const arr = JSON.stringify([
      { candidates: [{ content: { parts: [{ text: 'A' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'B' }] } }], usageMetadata: { promptTokenCount: 3 } },
    ]);
    expect(parseGeminiChunks(arr)).toHaveLength(2);
    const sse = 'data: {"candidates":[{"content":{"parts":[{"text":"A"}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"B"}]}}]}\n';
    const chunks = parseGeminiChunks(sse);
    expect(chunks.map((c) => c.candidates?.[0]?.content?.parts?.[0]?.text)).toEqual(['A', 'B']);
  });
});

describe('kieCredits', () => {
  it('trả số dư; key sai (code 401) → lỗi', async () => {
    fetchMock.mockResolvedValueOnce(res({ code: 200, msg: 'success', data: 42 }));
    expect(await kieCredits('k')).toBe(42);
    expect(call(0).url).toBe('https://api.kie.ai/api/v1/chat/credit');
    fetchMock.mockResolvedValueOnce(res({ code: 401, msg: 'unauthorized' }));
    await expect(kieCredits('bad')).rejects.toThrow(/401/);
  });
});

describe('kieGenerateImage', () => {
  it('createTask → poll recordInfo tới success → tải ảnh về base64', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(res({ code: 200, msg: 'success', data: { taskId: 't1' } }))
      .mockResolvedValueOnce(res({ code: 200, data: { state: 'generating' } }))
      .mockResolvedValueOnce(
        res({ code: 200, data: { state: 'success', resultJson: '{"resultUrls":["https://cdn.kie.ai/a.png"]}' } }),
      );
    const p = kieGenerateImage('k', { prompt: 'mèo', size: '1536x1024' });
    await vi.runAllTimersAsync();
    const out = await p;

    const created = call(0);
    expect(created.url).toBe('https://api.kie.ai/api/v1/jobs/createTask');
    expect(created.body).toEqual({
      model: KIE_DEFAULT_IMAGE_MODEL,
      input: { prompt: 'mèo', aspect_ratio: '16:9', output_format: 'png' },
    });
    expect(call(1).url).toBe('https://api.kie.ai/api/v1/jobs/recordInfo?taskId=t1');
    expect(safeFetchBuffer).toHaveBeenCalledWith('https://cdn.kie.ai/a.png');
    expect(out).toEqual({ b64: Buffer.from('PNGDATA').toString('base64'), model: 'google/nano-banana' });
  });

  it('state fail → ném lỗi kèm failMsg', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(res({ code: 200, data: { taskId: 't2' } }))
      .mockResolvedValueOnce(res({ code: 200, data: { state: 'fail', failMsg: 'nội dung bị chặn' } }));
    const p = kieGenerateImage('k', { prompt: 'x', size: '1024x1024', model: 'gpt-image/1.5-text-to-image' });
    const assertion = expect(p).rejects.toThrow(/nội dung bị chặn/);
    await vi.runAllTimersAsync();
    await assertion;
    expect(call(0).body.input).toEqual({ prompt: 'x', aspect_ratio: '1:1', quality: 'medium' });
  });

  it('tỉ lệ ảnh theo model: gpt-image dùng 3:2 / 2:3', () => {
    expect(kieAspectRatio('gpt-image/1.5-text-to-image', '1536x1024')).toBe('3:2');
    expect(kieAspectRatio('gpt-image/1.5-text-to-image', '1024x1536')).toBe('2:3');
    expect(kieAspectRatio('google/imagen4-fast', '1024x1536')).toBe('9:16');
  });
});
