import type { AuthUser, Session } from '../types';
import { REFRESH_KEY, TOKEN_KEY, USER_KEY } from './apiClient';

export function loadSession(): Session | null {
  try {
    const token =
      localStorage.getItem(TOKEN_KEY) ?? localStorage.getItem('token');
    const rawUser =
      localStorage.getItem(USER_KEY) ?? localStorage.getItem('user');
    if (!token || !rawUser) return null;
    const user = JSON.parse(rawUser) as AuthUser;
    if (!user || typeof user !== 'object' || !user.role) return null;
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    return refreshToken ? { token, refreshToken, user } : { token, user };
  } catch {
    return null;
  }
}

export function saveSession(session: Session): void {
  localStorage.setItem(TOKEN_KEY, session.token);
  localStorage.setItem(USER_KEY, JSON.stringify(session.user));
  if (session.refreshToken) {
    localStorage.setItem(REFRESH_KEY, session.refreshToken);
  } else {
    localStorage.removeItem(REFRESH_KEY);
  }
  localStorage.removeItem('token');
  localStorage.removeItem('user');
}

export function clearSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem('token');
  localStorage.removeItem('user');
}
