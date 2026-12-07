const TOKEN_STORAGE_KEY = 'fms_auth_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export interface ApiRequestOptions extends RequestInit {
  passivePoll?: boolean;
}

export async function apiRequest<T = any>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { passivePoll, ...fetchOptions } = options;
  const token = getStoredToken();
  const isNativeApk = typeof window !== 'undefined' && Boolean((window as any).GalaxyFleetNative);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    ...(isNativeApk ? { 'X-Client-Platform': 'android-apk' } : {}),
    ...(passivePoll ? { 'X-Background-Poll': '1' } : {}),
    ...((fetchOptions.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const normalizedPath = path.startsWith('http') || path.startsWith('/') ? path : `/${path}`;
  const method = String(fetchOptions.method || 'GET').toUpperCase();
  const isRetryableMethod = method === 'GET' || method === 'HEAD';

  let res: Response;
  let rawText = '';
  let attempt = 0;
  while (true) {
    res = await fetch(normalizedPath, {
      cache: 'no-store',
      ...fetchOptions,
      headers,
    });
    rawText = await res.text().catch(() => '');
    const isTransientHtml5xx =
      isRetryableMethod &&
      attempt === 0 &&
      (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) &&
      (!rawText.trim() || rawText.trim().startsWith('<'));
    if (isTransientHtml5xx) {
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, 700));
      continue;
    }
    break;
  }

  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      const trimmed = rawText.trim();
      if (trimmed && !trimmed.startsWith('<')) {
        data = { error: trimmed.slice(0, 300) };
      } else if (trimmed.startsWith('<')) {
        data = {
          error:
            res.status === 404
              ? 'Requested service endpoint was not found. Please refresh the page.'
              : `Server returned status ${res.status}. Please try again.`,
        };
      }
    }
  }
  if (!res.ok) {
    if (res.status === 401 && token && !normalizedPath.includes('/api/auth/login') && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('gf:session-expired', {
            detail: { code: data?.code || 'SESSION_EXPIRED', error: data?.error || '' },
          })
        );
      } catch {}
    }
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data as T;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
