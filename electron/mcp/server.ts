import * as http from 'http';
import type { AddressInfo } from 'net';

export type ToolResult = { text: string; isError?: boolean };

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpEndpoint {
  tools: McpTool[];
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
}

export type TextRoute = (req: http.IncomingMessage, body: string) => Promise<[number, string]>;

export interface McpServerRoutes {
  /** Resolves `POST /mcp/<token>` to the endpoint it serves, if the token is live. */
  endpoint: (token: string) => McpEndpoint | undefined;
  /** Plain-text routes on the same server, keyed by exact path. */
  text: Record<string, TextRoute>;
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export class McpHttpServer {
  private server: http.Server | null = null;
  private port: Promise<number> | null = null;

  constructor(private routes: McpServerRoutes) {}

  listen(): Promise<number> {
    if (!this.port) {
      const server = http.createServer((req, res) => this.handle(req, res));
      this.server = server;
      this.port = new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
      });
    }
    return this.port;
  }

  dispose(): void {
    this.server?.close();
    this.server = null;
    this.port = null;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = req.url ?? '';
    const textRoute = Object.hasOwn(this.routes.text, url) ? this.routes.text[url] : undefined;
    const token = /^\/mcp\/([0-9a-f]+)$/.exec(url)?.[1];
    const endpoint = token ? this.routes.endpoint(token) : undefined;
    if (!endpoint && !textRoute) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', async () => {
      if (!endpoint) {
        const [status, text] = await textRoute!(req, body);
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(text);
        return;
      }
      let parsed: JsonRpcRequest | JsonRpcRequest[];
      try {
        parsed = JSON.parse(body);
      } catch {
        this.reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const messages = Array.isArray(parsed) ? parsed : [parsed];
      const responses = (await Promise.all(messages.map((m) => this.dispatch(endpoint, m)))).filter(
        (r): r is object => r !== null
      );
      if (responses.length === 0) {
        res.writeHead(202).end();
      } else {
        this.reply(res, 200, Array.isArray(parsed) ? responses : responses[0]);
      }
    });
  }

  private reply(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  }

  private async dispatch(endpoint: McpEndpoint, msg: JsonRpcRequest): Promise<object | null> {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    if (msg.id === undefined || msg.id === null) return null;
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        return ok({
          protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'jscode', version: '1.0.0' },
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: endpoint.tools });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        let result: ToolResult;
        try {
          result = await endpoint.call(name, args);
        } catch (err) {
          result = { text: err instanceof Error ? err.message : String(err), isError: true };
        }
        return ok({ content: [{ type: 'text', text: result.text }], isError: result.isError ?? false });
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  }
}
