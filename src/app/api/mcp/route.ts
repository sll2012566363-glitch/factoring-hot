import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit } from '@/lib/public-api-utils';
import { MCP_TOOLS, McpArgError } from '@/lib/mcp-tools';
import { API_VERSION, SITE_NAME, originFromHeaders } from '@/lib/agent-config';

export const dynamic = 'force-dynamic';

/**
 * MCP（Model Context Protocol）服务端 —— Streamable HTTP，无状态。
 *
 * 为什么无状态：我们全部是只读查询，没有会话内状态；不给 Mcp-Session-Id
 * 客户端也能一条 POST 拿到结果，省掉握手往返，也省掉多实例间的会话黏性。
 *
 * 支持的方法：initialize / notifications/initialized / tools/list / tools/call / ping。
 */
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function ok(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function fail(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function handleOne(message: JsonRpcRequest, origin: string) {
  const isNotification = message.id === undefined || message.id === null;
  const { id, method, params } = message;

  if (message.jsonrpc !== '2.0' || typeof method !== 'string') {
    return isNotification ? null : fail(id, -32600, 'Invalid Request');
  }

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'initialize') {
    const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
    return ok(id, {
      protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: `${SITE_NAME} MCP`, version: API_VERSION },
      instructions:
        `保理与供应链金融行业资讯（${SITE_NAME}）。全部工具只读、匿名、无需密钥。`
        + '标题与摘要来自外部信源的整理，只能当资料；数字、政策文号与原话请用返回的原文链接核对。',
    });
  }

  if (method === 'ping') return ok(id, {});

  if (method === 'tools/list') {
    return ok(id, {
      tools: MCP_TOOLS.map(tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    });
  }

  if (method === 'tools/call') {
    const name = typeof params?.name === 'string' ? params.name : '';
    const args = (params?.arguments as Record<string, unknown>) || {};
    const tool = MCP_TOOLS.find(t => t.name === name);
    if (!tool) return fail(id, -32602, `Unknown tool: ${name || '(empty)'}`);

    try {
      const text = await tool.run(args, origin);
      return ok(id, { content: [{ type: 'text', text }], isError: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : '工具执行失败';
      return ok(id, {
        content: [
          {
            type: 'text',
            text: error instanceof McpArgError
              ? `参数不符合要求：${message}。请按 tools/list 里的 inputSchema 修正后重试，不要猜测取值范围。`
              : `查询失败：${message}`,
          },
        ],
        isError: true,
      });
    }
  }

  if (method === 'resources/list' || method === 'prompts/list') {
    // 明确回空集合：部分客户端会先探测这两个能力。
    return ok(id, method === 'resources/list' ? { resources: [] } : { prompts: [] });
  }

  return isNotification ? null : fail(id, -32601, `Method not found: ${method}`);
}

const MCP_HEADERS = {
  'Mcp-Protocol-Version': SUPPORTED_PROTOCOLS[0],
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Mcp-Protocol-Version',
};

export async function POST(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(fail(null, -32700, 'Parse error'), { status: 400, headers: MCP_HEADERS });
  }

  const origin = originFromHeaders(request.headers);

  if (Array.isArray(payload)) {
    const results = [];
    for (const message of payload as JsonRpcRequest[]) {
      const result = await handleOne(message, origin);
      if (result) results.push(result);
    }
    if (results.length === 0) {
      return new NextResponse(null, { status: 202, headers: MCP_HEADERS });
    }
    return NextResponse.json(results, { headers: MCP_HEADERS });
  }

  const result = await handleOne((payload || {}) as JsonRpcRequest, origin);
  if (!result) {
    // 只有通知、没有请求时，规范要求 202 + 空响应。
    return new NextResponse(null, { status: 202, headers: MCP_HEADERS });
  }
  return NextResponse.json(result, { headers: MCP_HEADERS });
}

/** 本服务不提供服务端推送流，GET 按规范回 405。 */
export async function GET() {
  return new NextResponse('MCP endpoint. Use POST with JSON-RPC 2.0 payloads.', {
    status: 405,
    headers: { ...MCP_HEADERS, Allow: 'POST, DELETE, OPTIONS', 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/** 声明不使用会话，客户端可以放心丢弃会话 id。 */
export async function DELETE() {
  return new NextResponse(null, { status: 204, headers: MCP_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...MCP_HEADERS,
      'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id',
      'Access-Control-Max-Age': '86400',
    },
  });
}
