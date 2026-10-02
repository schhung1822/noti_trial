// Kie.ai - cổng API trung gian giá rẻ, MỘT key gọi được cả GPT lẫn Gemini (chat + tạo ảnh).
// Tài liệu: https://docs.kie.ai. Auth: "Authorization: Bearer <key>". Server-only.
// Chỉ nối các model GPT/Gemini RẺ (danh sách curated bên dưới, xếp rẻ → đắt hơn):
// - Chat GPT:    POST /{model}/v1/chat/completions (schema OpenAI, model nằm trong path).
// - Chat Gemini: POST /gemini/v1/models/{model}:streamGenerateContent (schema Google, stream:false).
// - Ảnh: BẤT ĐỒNG BỘ - POST /api/v1/jobs/createTask → taskId → poll GET /api/v1/jobs/recordInfo
//   tới khi state=success → tải ảnh từ resultUrls về base64 (app tự lưu vào public/generated).
// Lưu ý: kie hay trả HTTP 200 kèm {"code": 401|402|..., "msg"} khi lỗi → phải kiểm cả `code`.
import { safeFetchBuffer } from '../security/safe-fetch';

const BASE = 'https://api.kie.ai';
const CHAT_TIMEOUT_MS = 180_000;
const IMAGE_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 3_000;

// Model chat (rẻ nhất đứng đầu). Gemini Flash rẻ hơn GPT nhiều → mặc định Gemini 3.5 Flash.
export const KIE_CHAT_MODELS = ['gemini-3-5-flash', 'gemini-3-6-flash', 'gemini-3-7-flash', 'gpt-5-2'];

// Model ảnh (rẻ nhất đứng đầu, ~0.02 USD/ảnh cho 2 model đầu). Id đúng như kie yêu cầu.
export const KIE_IMAGE_MODELS = [
  'google/nano-banana',
  'google/imagen4-fast',
  'nano-banana-2-lite',
  'gpt-image/1.5-text-to-image',
];
export const KIE_DEFAULT_IMAGE_MODEL = KIE_IMAGE_MODELS[0];

export interface KieChatInput {
  system: string;
  prompt: string;
}

export interface KieChatResult {
  text: string;
  inTokens: number;
  outTokens: number;
}

interface KieEnvelope {
  code?: number;
  msg?: string;
}

function authHeaders(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}`, 'content-type': 'application/json' };
}

async function kieFetch(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new Error('Hết thời gian chờ phản hồi từ kie.ai (timeout). Thử lại hoặc đổi model.');
    }
    throw new Error(`Không gọi được kie.ai (mạng): ${e instanceof Error ? e.message : 'unknown'}`);
  }
}

// Ném lỗi dạng "kie <status>: ..." (friendlyProviderError đọc mã trạng thái) nếu HTTP lỗi
// HOẶC body báo code ≠ 200. Trả body đã đọc (text) để caller parse tiếp.
async function readOrThrow(res: Response): Promise<string> {
  const text = await res.text();
  if (!res.ok) throw new Error(`kie ${res.status}: ${text.slice(0, 300)}`);
  const env = safeJson<KieEnvelope>(text);
  if (env && typeof env.code === 'number' && env.code !== 200 && !('choices' in env) && !('candidates' in env)) {
    throw new Error(`kie ${env.code}: ${env.msg ?? 'lỗi không rõ'}`);
  }
  return text;
}

function safeJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function isKieGeminiModel(model: string): boolean {
  return /^gemini/i.test(model);
}

// ─── Chat ───

export async function kieChat(key: string, model: string, input: KieChatInput): Promise<KieChatResult> {
  return isKieGeminiModel(model) ? kieGeminiChat(key, model, input) : kieGptChat(key, model, input);
}

async function kieGptChat(key: string, model: string, input: KieChatInput): Promise<KieChatResult> {
  const res = await kieFetch(
    `${BASE}/${encodeURIComponent(model)}/v1/chat/completions`,
    {
      method: 'POST',
      headers: authHeaders(key),
      body: JSON.stringify({
        messages: [
          { role: 'system', content: [{ type: 'text', text: input.system }] },
          { role: 'user', content: [{ type: 'text', text: input.prompt }] },
        ],
        // Suy luận "low" = ít token ẩn → rẻ + nhanh; đủ cho viết/chấm bài.
        reasoning_effort: 'low',
      }),
    },
    CHAT_TIMEOUT_MS,
  );
  const data = safeJson<{
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  }>(await readOrThrow(res));
  return {
    text: data?.choices?.[0]?.message?.content ?? '',
    inTokens: data?.usage?.prompt_tokens ?? 0,
    outTokens: data?.usage?.completion_tokens ?? 0,
  };
}

interface GeminiChunk {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

// streamGenerateContent có thể trả: 1 object, MẢNG chunk (JSON), hoặc SSE ("data: {...}").
// Gom hết về danh sách chunk để xử lý chung.
export function parseGeminiChunks(text: string): GeminiChunk[] {
  const trimmed = text.trim();
  const direct = safeJson<GeminiChunk | GeminiChunk[]>(trimmed);
  if (direct) return Array.isArray(direct) ? direct : [direct];
  return trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('data:'))
    .map((l) => safeJson<GeminiChunk>(l.slice(5).trim()))
    .filter((c): c is GeminiChunk => c !== null);
}

async function kieGeminiChat(key: string, model: string, input: KieChatInput): Promise<KieChatResult> {
  const res = await kieFetch(
    `${BASE}/gemini/v1/models/${encodeURIComponent(model)}:streamGenerateContent`,
    {
      method: 'POST',
      headers: authHeaders(key),
      body: JSON.stringify({
        stream: false,
        // kie chưa ghi nhận systemInstruction → gộp chỉ dẫn hệ thống vào đầu lượt user.
        contents: [{ role: 'user', parts: [{ text: `${input.system}\n\n${input.prompt}` }] }],
        generationConfig: { thinkingConfig: { includeThoughts: false, thinkingLevel: 'low' } },
      }),
    },
    CHAT_TIMEOUT_MS,
  );
  const chunks = parseGeminiChunks(await readOrThrow(res));
  const text = chunks
    .flatMap((c) => c.candidates?.[0]?.content?.parts ?? [])
    .filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('');
  // usageMetadata cộng dồn theo chunk → lấy chunk CUỐI có usage.
  const usage = [...chunks].reverse().find((c) => c.usageMetadata)?.usageMetadata;
  return {
    text,
    inTokens: usage?.promptTokenCount ?? 0,
    // Token "suy nghĩ" tính phí như output → cộng vào.
    outTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
  };
}

// Kiểm key KHÔNG tốn credit: đọc số dư (GET /api/v1/chat/credit). Key hợp lệ dù số dư 0 vẫn OK.
export async function kieCredits(key: string): Promise<number> {
  const res = await kieFetch(`${BASE}/api/v1/chat/credit`, { headers: authHeaders(key) }, 30_000);
  const data = safeJson<{ data?: number }>(await readOrThrow(res));
  return Number(data?.data ?? 0);
}

// ─── Ảnh ───

export type KieImageSize = '1024x1024' | '1536x1024' | '1024x1536';

// Tỉ lệ theo model: gpt-image 1.5 chỉ nhận 1:1 / 3:2 / 2:3; các model Google nhận 16:9 / 9:16.
export function kieAspectRatio(model: string, size: KieImageSize): string {
  if (size === '1024x1024') return '1:1';
  const landscape = size === '1536x1024';
  if (/^gpt-image/i.test(model)) return landscape ? '3:2' : '2:3';
  return landscape ? '16:9' : '9:16';
}

function imageInput(model: string, prompt: string, size: KieImageSize): Record<string, unknown> {
  const input: Record<string, unknown> = { prompt, aspect_ratio: kieAspectRatio(model, size) };
  if (model === 'google/nano-banana') input.output_format = 'png';
  if (/^gpt-image/i.test(model)) input.quality = 'medium'; // medium = mức rẻ của gpt-image
  return input;
}

interface TaskInfo {
  state?: 'waiting' | 'queuing' | 'generating' | 'success' | 'fail';
  resultJson?: string;
  failMsg?: string;
  creditsConsumed?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Tạo 1 ảnh, trả base64 + model thực dùng. Model lạ (không thuộc danh sách) → model mặc định rẻ nhất.
export async function kieGenerateImage(
  key: string,
  opts: { prompt: string; size: KieImageSize; model?: string },
): Promise<{ b64: string; model: string }> {
  const model = opts.model && KIE_IMAGE_MODELS.includes(opts.model) ? opts.model : KIE_DEFAULT_IMAGE_MODEL;
  const created = await kieFetch(
    `${BASE}/api/v1/jobs/createTask`,
    {
      method: 'POST',
      headers: authHeaders(key),
      body: JSON.stringify({ model, input: imageInput(model, opts.prompt, opts.size) }),
    },
    30_000,
  );
  const taskId = safeJson<{ data?: { taskId?: string } }>(await readOrThrow(created))?.data?.taskId;
  if (!taskId) throw new Error('kie.ai không trả taskId khi tạo ảnh.');

  const deadline = Date.now() + IMAGE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const res = await kieFetch(
      `${BASE}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,
      { headers: authHeaders(key) },
      30_000,
    );
    const info = safeJson<{ data?: TaskInfo }>(await readOrThrow(res))?.data;
    if (info?.state === 'fail') throw new Error(`kie.ai tạo ảnh thất bại: ${info.failMsg ?? 'không rõ lý do'}`);
    if (info?.state === 'success') {
      const url = safeJson<{ resultUrls?: string[] }>(info.resultJson ?? '')?.resultUrls?.[0];
      if (!url) throw new Error('kie.ai không trả URL ảnh.');
      // Tải qua safeFetchBuffer: chặn SSRF + giới hạn dung lượng (URL do dịch vụ ngoài trả về).
      const { buffer } = await safeFetchBuffer(url);
      return { b64: buffer.toString('base64'), model };
    }
  }
  throw new Error('kie.ai tạo ảnh quá lâu (timeout). Thử lại sau.');
}
