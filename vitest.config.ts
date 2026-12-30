import { defineConfig } from 'vitest/config';

// Test unit cho logic thuần (scoring, markdown/XSS, SSRF classifier, json-store).
// Môi trường node (không cần DOM). Path alias @/ lấy từ tsconfig (hỗ trợ native).
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    // Test LUÔN chạy trên kho file và không có DB: Prisma tự nạp .env khi được import, nếu không
    // khóa ở đây thì test sẽ ghi vào database khai trong .env (có thể là DB thật).
    env: { STORAGE_DRIVER: 'file', DATABASE_URL: '' },
    include: ['tests/**/*.test.ts'],
  },
});
