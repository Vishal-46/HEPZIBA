import axios, { AxiosError } from 'axios';

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
if (import.meta.env.PROD && (!rawBaseUrl || !/^https:\/\//i.test(rawBaseUrl))) {
  throw new Error('VITE_API_BASE_URL must be configured as an https:// URL in production.');
}
export const API_BASE_URL = rawBaseUrl || 'http://localhost:3000';

export const TOKEN_KEY = 'hepziba.token';
export const USER_KEY = 'hepziba.user';
export const REFRESH_KEY = 'hepziba.refresh';

/** Read the stored token. Supports the legacy `token` key for backward compat. */
export function getStoredToken(): string | null {
  try {
    return (
      localStorage.getItem(TOKEN_KEY) ?? localStorage.getItem('token')
    );
  } catch {
    return null;
  }
}

function getStoredRefreshToken(): string | null {
  try {
    return localStorage.getItem(REFRESH_KEY);
  } catch {
    return null;
  }
}

export function clearStoredAuth(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(REFRESH_KEY);
    // Legacy key cleanup.
    localStorage.removeItem('token');
    localStorage.removeItem('user');
  } catch {
    // Storage may be unavailable (private mode); ignore.
  }
}

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export const SESSION_UPDATED_EVENT = 'hepziba:session-updated';

class RefreshTransientError extends Error {
  constructor(message = 'Session refresh temporarily unavailable') {
    super(message);
    this.name = 'RefreshTransientError';
  }
}

async function performRefreshLocked(failedToken?: string): Promise<string | null> {
  // Re-read storage inside lock so another tab that just rotated wins.
  const currentToken = getStoredToken();
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return null;

  if (failedToken && currentToken && currentToken !== failedToken) {
    return currentToken;
  }

  try {
    const res = await axios.post(
      `${API_BASE_URL}/auth/refresh`,
      { refreshToken },
      { timeout: 15000 },
    );
    const data = res.data as { token?: string; refreshToken?: string; user?: unknown };
    if (!data?.token) {
      throw new RefreshTransientError('Invalid refresh response');
    }
    // Abort persistence if the user logged out (or another session replaced storage) while in flight.
    if (getStoredRefreshToken() !== refreshToken) {
      void axios
        .post(
          `${API_BASE_URL}/auth/logout`,
          data.refreshToken ? { refreshToken: data.refreshToken } : {},
          { headers: { Authorization: `Bearer ${data.token}` }, timeout: 5000 },
        )
        .catch(() => {});
      return null;
    }
    try {
      localStorage.setItem(TOKEN_KEY, data.token);
      if (data.refreshToken) localStorage.setItem(REFRESH_KEY, data.refreshToken);
      if (data.user) localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(SESSION_UPDATED_EVENT));
      }
    } catch {
      // Storage unavailable; the retry below still uses the new token.
    }
    return data.token;
  } catch (err) {
    if (err instanceof RefreshTransientError) throw err;
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      if (status === 401 || status === 400) {
        // Another tab may have rotated right before us without Web Locks;
        // if storage now has a newer token, reuse it instead of logging out.
        const tokenAfter = getStoredToken();
        if (failedToken && tokenAfter && tokenAfter !== failedToken) return tokenAfter;
        return null;
      }
    }
    throw new RefreshTransientError('Could not refresh session right now');
  }
}

// Single-flight silent refresh: concurrent 401s share one /auth/refresh call,
// and browser tabs serialize via Web Locks when available.
let inflightRefresh: Promise<string | null> | null = null;
function runRefresh(failedToken?: string): Promise<string | null> {
  if (!getStoredRefreshToken()) return Promise.resolve(null);
  if (!inflightRefresh) {
    const execute = async (): Promise<string | null> => {
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        return navigator.locks.request('hepziba-auth-refresh', async () => {
          return performRefreshLocked(failedToken);
        });
      }
      return performRefreshLocked(failedToken);
    };
    inflightRefresh = execute().finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}

function redirectToLogin(): void {
  // Avoid redirect loops when already on /login or in a test env.
  if (
    typeof window !== 'undefined' &&
    !window.location.pathname.startsWith('/login')
  ) {
    window.location.href = '/login';
  }
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as (typeof error.config & { _retry?: boolean }) | undefined;
    if (error.response?.status === 401 && original && !original._retry) {
      original._retry = true;
      try {
        const fresh = await runRefresh();
        if (fresh) {
          original.headers = original.headers ?? {};
          (original.headers as Record<string, string>).Authorization = `Bearer ${fresh}`;
          return apiClient(original);
        }
      } catch (refreshErr) {
        if (refreshErr instanceof RefreshTransientError) {
          return Promise.reject(error);
        }
      }
    }
    if (error.response?.status === 401) {
      clearStoredAuth();
      redirectToLogin();
    }
    return Promise.reject(error);
  },
);

/** Extract a human-readable message from an axios/fetch error payload. */
export function apiErrorMessage(error: unknown, fallback = 'Request failed'): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { error?: string; message?: string } | undefined;
    return data?.error || data?.message || error.message || fallback;
  }
  if (error instanceof Error) return error.message || fallback;
  return fallback;
}

export default apiClient;
