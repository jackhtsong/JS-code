type Json = Record<string, unknown>;

export interface RpcMessage {
  id?: string | number | null;
  method?: string;
  params?: Json;
  result?: Json;
  error?: { message?: string };
}

/** JSON-RPC over a CLI's stdin and stdout, one message per line. */
export class RpcClient {
  private lastId = 0;
  private waiting = new Map<number, { onResult: (result: Json) => void; onError: (message: string) => void }>();

  constructor(private write: (message: object) => void) {}

  request(
    method: string,
    params: object,
    onResult: (result: Json) => void,
    onError: (message: string) => void
  ): void {
    const id = ++this.lastId;
    this.waiting.set(id, { onResult, onError });
    this.write({ jsonrpc: '2.0', id, method, params });
  }

  notify(method: string, params?: object): void {
    this.write({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
  }

  respond(id: string | number, result: object): void {
    this.write({ jsonrpc: '2.0', id, result });
  }

  refuse(id: string | number, message: string): void {
    this.write({ jsonrpc: '2.0', id, error: { code: -32601, message } });
  }

  /** Handles answers to our own requests. Returns the message if the CLI sent a request or notification. */
  receive(line: string): (RpcMessage & { method: string }) | undefined {
    let msg: RpcMessage | null;
    try {
      msg = JSON.parse(line) as RpcMessage | null;
    } catch {
      return undefined;
    }
    if (!msg || typeof msg !== 'object') return undefined;
    if (typeof msg.method === 'string') return msg as RpcMessage & { method: string };
    const waiting = typeof msg.id === 'number' ? this.waiting.get(msg.id) : undefined;
    if (!waiting) return undefined;
    this.waiting.delete(msg.id as number);
    if (msg.error) waiting.onError(msg.error.message || 'The request failed.');
    else waiting.onResult(msg.result ?? {});
    return undefined;
  }
}
