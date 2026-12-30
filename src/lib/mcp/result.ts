// Kết quả tool MCP: text JSON (cho mọi client) + structuredContent (cho client đọc dữ liệu có cấu trúc).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export function ok(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

export function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}
