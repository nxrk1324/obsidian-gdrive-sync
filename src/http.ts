// Minimal HTTP abstraction so providers/device-flow stay testable while
// production uses Obsidian's requestUrl (no CORS limits, works on mobile)
// instead of fetch. main.ts injects the requestUrl-backed implementation;
// tests inject fakes.

export interface HttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  arrayBuffer: ArrayBuffer;
  /** Case-insensitive response header lookup. */
  header(name: string): string | null;
  /** Parse body as JSON. Throws on invalid JSON. */
  json<T>(): T;
}

export type HttpFn = (req: HttpRequest) => Promise<HttpResponse>;

export function isOkStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

/** Parse JSON without leaking `any` into callers (directory lint). */
export function parseJson<T>(text: string): T {
  const value: unknown = JSON.parse(text);
  return value as T;
}

export function makeHttpResponse(
  status: number,
  headers: Record<string, string>,
  arrayBuffer: ArrayBuffer,
): HttpResponse {
  const text = new TextDecoder().decode(arrayBuffer);
  return {
    status,
    headers,
    text,
    arrayBuffer,
    header(name: string): string | null {
      const lower = name.toLowerCase();
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower) return v;
      }
      return null;
    },
    json<T>(): T {
      return parseJson<T>(text);
    },
  };
}

/** application/x-www-form-urlencoded body for OAuth token endpoints. */
export function formBody(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

/** Exact ArrayBuffer view of a Uint8Array (requestUrl body type). */
export function bytesBody(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}
