/**
 * RoyceCo — Victorian Property Data MCP connector
 *
 * An authless remote MCP server over Streamable HTTP. It exposes free, open
 * Victorian government spatial data (all CC BY 4.0) as tools for property due
 * diligence. There are no credentials and no secrets: every upstream service is
 * public and keyless.
 *
 * Endpoints:
 *   POST /mcp   JSON-RPC 2.0 (the MCP endpoint — this is the URL you add to claude.ai)
 *   GET  /      human-readable health page
 *   GET  /health machine health check
 */

import { TOOLS } from './tools.js';

const SERVER_INFO = { name: 'royceco-vic-property', version: '1.0.0' };
const SUPPORTED_PROTOCOL = '2025-06-18';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, DELETE',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
};

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {
  status,
  headers: { 'Content-Type': 'application/json', ...CORS, ...extra },
});

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message, data) => ({
  jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) },
});

function toolDefinitions() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.schema,
  }));
}

async function callTool(name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) {
    return {
      content: [{ type: 'text', text: `Unknown tool: ${name}. Available: ${TOOLS.map((t) => t.name).join(', ')}` }],
      isError: true,
    };
  }
  try {
    const out = await tool.handler(args || {});
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
  } catch (e) {
    // Return the failure as tool content so the model can react rather than
    // the whole call dying. Never fabricate a result.
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: e.message || String(e),
          tool: name,
          args,
          detail: e.detail || undefined,
          guidance:
            'This is an upstream data failure, not a finding. Do NOT treat it as a nil result. ' +
            'Retry once, then fall back to a dated VicPlan planning property report and record ' +
            'the item as "Not checked" in the report.',
        }, null, 2),
      }],
      isError: true,
    };
  }
}

async function handleRpc(message) {
  const { id, method, params } = message;

  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: params?.protocolVersion || SUPPORTED_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          'Victorian open government property data for due diligence. Start with ' +
          'vic_site_screen for any new deal. Every response carries `caveats` and an ' +
          '`authoritative_source` — read them, and cite the authoritative source in a ' +
          'report rather than this connector. A nil result from a register means "not ' +
          'listed", never "not affected".',
      });

    case 'notifications/initialized':
    case 'initialized':
      return null; // notification — no response

    case 'ping':
      return rpcResult(id, {});

    case 'tools/list':
      return rpcResult(id, { tools: toolDefinitions() });

    case 'tools/call': {
      const name = params?.name;
      if (!name) return rpcError(id, -32602, 'Missing tool name');
      return rpcResult(id, await callTool(name, params.arguments));
    }

    case 'resources/list':
      return rpcResult(id, { resources: [] });
    case 'prompts/list':
      return rpcResult(id, { prompts: [] });

    default:
      if (String(method || '').startsWith('notifications/')) return null;
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

const HEALTH_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>RoyceCo — Victorian Property Data MCP</title>
<style>
 :root{--ink:#111111;--stone:#B9AB8E;--warm:#8A8578;--off:#F5F3EF}
 *{box-sizing:border-box}
 body{margin:0;background:#fff;color:var(--ink);
   font:15px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif}
 .wrap{max-width:760px;margin:0 auto;padding:56px 24px 72px}
 h1{font:700 26px/1.2 "Archivo Black",Archivo,Arial Black,sans-serif;
   text-transform:uppercase;letter-spacing:.01em;margin:0 0 6px}
 .kicker{font:700 11px/1 Archivo,Arial,sans-serif;letter-spacing:.18em;
   text-transform:uppercase;color:var(--warm);margin:0 0 18px}
 .rule{height:2px;background:var(--stone);margin:22px 0 26px}
 h2{font:700 13px/1 Archivo,Arial,sans-serif;letter-spacing:.1em;
   text-transform:uppercase;margin:30px 0 10px}
 code{background:var(--off);padding:2px 6px;border-radius:3px;font-size:13px}
 pre{background:var(--off);padding:14px 16px;border-radius:4px;overflow:auto;font-size:13px}
 ul{padding-left:20px;margin:8px 0} li{margin:4px 0}
 .ok{display:inline-block;background:var(--ink);color:#fff;font:700 10px/1 Archivo,sans-serif;
   letter-spacing:.14em;text-transform:uppercase;padding:6px 10px;border-radius:2px}
 footer{margin-top:44px;padding-top:16px;border-top:1px solid #E5E1D8;
   color:var(--warm);font-size:12px}
</style></head><body><div class="wrap">
<p class="kicker">RoyceCo · MCP Connector</p>
<h1>Victorian Property Data</h1>
<p class="ok">Running</p>
<div class="rule"></div>
<p>An authless Model Context Protocol server exposing free, open Victorian
government spatial data for property due diligence. No credentials, no secrets —
every upstream service is public and keyless.</p>
<h2>Connect it</h2>
<p>Add this URL as a custom connector in claude.ai:</p>
<pre>__MCP_URL__</pre>
<h2>Tools</h2>
<ul>__TOOL_LIST__</ul>
<h2>Data sources</h2>
<ul>
<li>Vicmap Address, Property, Parcel, Planning, Crown Land Tenure, Admin — Dept of Transport and Planning</li>
<li>VicPlan planning scheme overlays, heritage and growth areas</li>
<li>Victorian Flood Database — CFA, DEECA</li>
<li>Victoria Unearthed — EPA Victoria priority sites, audits, licences, landfills</li>
<li>Victorian Planning Authority — precinct structure plans, potential GAIC land</li>
</ul>
<footer>
Contains Vicmap data © State of Victoria (Department of Transport and Planning),
licensed under CC BY 4.0. Indicative only — not a substitute for a dated VicPlan
planning property report, a LANDATA title search or a council property enquiry.
</footer>
</div></body></html>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz')) {
      return json({
        status: 'ok',
        server: SERVER_INFO,
        protocol: SUPPORTED_PROTOCOL,
        tools: TOOLS.map((t) => t.name),
      });
    }

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const items = TOOLS
        .map((t) => `<li><code>${t.name}</code> — ${t.description.split('.')[0]}.</li>`)
        .join('');
      const html = HEALTH_HTML
        .replace('__MCP_URL__', `${url.origin}/mcp`)
        .replace('__TOOL_LIST__', items);
      return new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS },
      });
    }

    // The MCP endpoint. Accept a couple of paths so a mis-typed URL still works.
    const isMcpPath = ['/mcp', '/sse', '/', '/rpc'].includes(url.pathname);

    if (request.method === 'POST' && isMcpPath) {
      let payload;
      try {
        payload = await request.json();
      } catch {
        return json(rpcError(null, -32700, 'Parse error: body is not valid JSON'), 400);
      }

      // Batch
      if (Array.isArray(payload)) {
        const out = [];
        for (const msg of payload) {
          const r = await handleRpc(msg);
          if (r) out.push(r);
        }
        return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
      }

      const response = await handleRpc(payload);
      if (!response) return new Response(null, { status: 202, headers: CORS });
      return json(response);
    }

    // Streamable HTTP allows a GET SSE stream; this server is request/response
    // only, which the spec permits.
    if (request.method === 'GET' && isMcpPath) {
      return json(
        rpcError(null, -32000, 'This server does not offer an SSE stream. POST JSON-RPC to /mcp.'),
        405,
        { Allow: 'POST' },
      );
    }

    if (request.method === 'DELETE' && isMcpPath) {
      return new Response(null, { status: 204, headers: CORS });
    }

    return json(rpcError(null, -32601, `Not found: ${request.method} ${url.pathname}`), 404);
  },
};
