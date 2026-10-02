// Provider TẠO ẢNH dùng chung cho UI (trang Cài đặt ảnh AI + ImageAiPicker). Client-safe.
// Phía server: src/lib/ai/images.ts (IMAGE_MODELS) - giữ 2 danh sách đồng bộ.
export type ImageProviderId = 'openai' | 'gemini' | 'kie';

export const IMAGE_PROVIDER_IDS: ImageProviderId[] = ['openai', 'gemini', 'kie'];

export function isImageProvider(id: string): id is ImageProviderId {
  return (IMAGE_PROVIDER_IDS as string[]).includes(id);
}

// Tên AI giữ nguyên tên gốc (thương hiệu), không dịch.
export const IMAGE_PROVIDER_LABEL: Record<ImageProviderId, string> = {
  openai: 'OpenAI (gpt-image / DALL·E)',
  gemini: 'Gemini (Imagen)',
  kie: 'Kie.ai (Nano Banana / Imagen / GPT Image)',
};

// Fallback nếu API không liệt kê được model ảnh (vd Imagen ẩn trong ListModels).
export const FALLBACK_IMAGE_MODELS: Record<ImageProviderId, string[]> = {
  openai: ['gpt-image-1', 'dall-e-3'],
  gemini: [
    'imagen-4.0-generate-001',
    'imagen-4.0-fast-generate-001',
    'imagen-4.0-ultra-generate-001',
    'gemini-2.5-flash-image',
  ],
  // Rẻ nhất đứng đầu (khớp KIE_IMAGE_MODELS ở src/lib/ai/kie.ts).
  kie: ['google/nano-banana', 'google/imagen4-fast', 'nano-banana-2-lite', 'gpt-image/1.5-text-to-image'],
};
