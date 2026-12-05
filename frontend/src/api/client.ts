/** Typed API client. Cookies carry the session; mutations additionally
 *  require the per-session CSRF token header (enforced by the backend). */

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, detail: string, code = "error") {
    super(detail);
    this.status = status;
    this.code = code;
  }
}

let csrfToken = "";
export function setCsrfToken(t: string) {
  csrfToken = t;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD") headers["X-CSRF-Token"] = csrfToken;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Network error — server unreachable", "network");
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON */
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.detail ?? `Request failed (${res.status})`,
      data?.code ?? "error");
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body?: unknown) => request<T>("POST", url, body),
  put: <T>(url: string, body?: unknown) => request<T>("PUT", url, body),
  patch: <T>(url: string, body?: unknown) => request<T>("PATCH", url, body),
  del: <T>(url: string) => request<T>("DELETE", url),
};

/** Raw upload helper (binary body, not JSON). */
export async function uploadChunk(url: string, data: Blob): Promise<{ received: number }> {
  const res = await fetch(url, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "X-CSRF-Token": csrfToken, "Content-Type": "application/octet-stream" },
    body: data,
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new ApiError(res.status, j.detail ?? "Upload failed", j.code);
  }
  return res.json();
}

export function downloadUrl(root: string, path: string): string {
  return `/api/files/download?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`;
}
export function rawUrl(root: string, path: string): string {
  return `/api/files/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`;
}
export function zipUrl(root: string, path: string): string {
  return `/api/files/zip?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`;
}
export function thumbUrl(root: string, path: string, size = 384): string {
  return `/api/files/thumbnail?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&size=${size}`;
}
