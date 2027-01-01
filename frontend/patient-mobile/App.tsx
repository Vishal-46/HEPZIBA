import { useCallback, useEffect, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, AppState, Platform, SafeAreaView, Text, View } from 'react-native';
import {
  useFonts,
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_700Bold,
} from '@expo-google-fonts/manrope';
import { Provider as PaperProvider, DefaultTheme } from 'react-native-paper';
import { NavigationContainer } from '@react-navigation/native';
import AuthScreen from './src/screens/AuthScreen';
import PatientHomeScreen from './src/screens/PatientHomeScreen';
import PwaInstallPrompt from './src/components/PwaInstallPrompt';
import { COLOR } from './theme';
import type { Session, User } from './src/utils/sessionTypes';
import {
  clearPushToken,
  clearSession,
  loadPushToken,
  loadSession,
  saveSession,
} from './src/utils/tokenStore';
import {
  configureApiClient,
  apiGet,
  isJwtExpiringSoon,
  RefreshTransientError,
} from './src/utils/apiClient';
import { ensureWebServiceWorker } from './src/utils/webServiceWorker';
import { API_BASE_URL } from './src/config/api';

const paperTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: COLOR.primary,
    background: COLOR.background,
    surface: COLOR.surface,
    // `DefaultTheme.colors.text` exists at runtime; keep the override typed loosely.
    ...( { text: COLOR.text } as object ),
  },
};

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [restoreError, setRestoreError] = useState('');
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const loggingOutRef = useRef(false);
  const inflightRefreshRef = useRef<Promise<string | null> | null>(null);
  const pwaRegistrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const reloadAfterPwaUpdateRef = useRef(false);
  const [pwaUpdateAvailable, setPwaUpdateAvailable] = useState(false);
  const [deferredPwaInstallPrompt, setDeferredPwaInstallPrompt] = useState<any>(null);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const clearDeferredInstallPrompt = useCallback(() => {
    if (typeof window !== 'undefined') {
      (window as any).__hepzibaDeferredInstallPrompt = null;
    }
    setDeferredPwaInstallPrompt(null);
  }, []);

  const [fontsLoaded] = useFonts({
    Manrope_400Regular,
    Manrope_500Medium,
    Manrope_700Bold,
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;

    const earlyPrompt = (window as any).__hepzibaDeferredInstallPrompt;
    if (earlyPrompt) {
      setDeferredPwaInstallPrompt(earlyPrompt);
    }

    const onBeforeInstallPrompt = (event: any) => {
      event.preventDefault();
      (window as any).__hepzibaDeferredInstallPrompt = event;
      setDeferredPwaInstallPrompt(event);
    };
    const onEarlyPromptCaptured = () => {
      const captured = (window as any).__hepzibaDeferredInstallPrompt;
      if (captured) setDeferredPwaInstallPrompt(captured);
    };
    const onAppInstalled = () => {
      (window as any).__hepzibaDeferredInstallPrompt = null;
      setDeferredPwaInstallPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('hepziba:beforeinstallprompt', onEarlyPromptCaptured);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('hepziba:beforeinstallprompt', onEarlyPromptCaptured);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  useEffect(() => {
    if (
      Platform.OS !== 'web' ||
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator)
    ) {
      return;
    }

    if (typeof navigator.storage?.persist === 'function') {
      void navigator.storage.persist().then((persisted) => {
        if (!persisted) {
          console.info('Persistent storage was not granted; the browser may evict offline app assets.');
        }
      }).catch((error) => {
        console.warn('Could not request persistent PWA storage:', error);
      });
    }

    let disposed = false;
    let registration: ServiceWorkerRegistration | null = null;
    let installingWorker: ServiceWorker | null = null;

    const onControllerChange = () => {
      if (reloadAfterPwaUpdateRef.current) window.location.reload();
    };

    const onUpdateFound = () => {
      installingWorker = registration?.installing ?? null;
      installingWorker?.addEventListener('statechange', onInstallingStateChange);
    };

    const onInstallingStateChange = () => {
      if (installingWorker?.state === 'installed' && navigator.serviceWorker.controller) {
        setPwaUpdateAvailable(true);
      }
      if (installingWorker && installingWorker.state !== 'installing') {
        installingWorker.removeEventListener('statechange', onInstallingStateChange);
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    void ensureWebServiceWorker()
      .then((serviceWorkerRegistration) => {
        if (disposed || !serviceWorkerRegistration) return;
        registration = serviceWorkerRegistration;
        pwaRegistrationRef.current = serviceWorkerRegistration;
        serviceWorkerRegistration.addEventListener('updatefound', onUpdateFound);
        if (serviceWorkerRegistration.waiting && navigator.serviceWorker.controller) {
          setPwaUpdateAvailable(true);
        }
        void serviceWorkerRegistration.update().catch((error) => {
          console.error('Could not check for a PWA update:', error);
        });
      })
      .catch((error) => {
        console.error('Could not register the PWA service worker:', error);
      });

    return () => {
      disposed = true;
      pwaRegistrationRef.current = null;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      registration?.removeEventListener('updatefound', onUpdateFound);
      installingWorker?.removeEventListener('statechange', onInstallingStateChange);
    };
  }, []);

  const applyPwaUpdate = useCallback(() => {
    const waitingWorker = pwaRegistrationRef.current?.waiting;
    if (!waitingWorker) {
      console.error('A PWA update was requested, but no waiting service worker is available.');
      setPwaUpdateAvailable(false);
      return;
    }

    reloadAfterPwaUpdateRef.current = true;
    try {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } catch (error) {
      reloadAfterPwaUpdateRef.current = false;
      console.error('Could not activate the PWA update:', error);
    }
  }, []);

  const handleLogout = useCallback(async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    const stale = sessionRef.current;
    // Clear the live ref before network calls so concurrent 401s cannot
    // re-enter logout or trigger a refresh loop.
    sessionRef.current = null;
    try {
      const pushToken = await loadPushToken().catch(() => null);
      // Best-effort push deactivation via direct fetch (never apiRequest, which
      // would attempt refresh / onUnauthorized on an expired JWT).
      if (stale?.token) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 4000);
          try {
            await fetch(`${API_BASE_URL}/patients/push-token`, {
              method: 'DELETE',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${stale.token}`,
              },
              body: JSON.stringify(pushToken ? { token: pushToken } : {}),
              signal: ctrl.signal,
            });
          } finally {
            clearTimeout(t);
          }
        } catch {
          // /auth/logout below also deactivates pushToken using refreshToken.
        }
        if (Platform.OS === 'web' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          try {
            const reg = await navigator.serviceWorker.getRegistration('/');
            const sub = await reg?.pushManager?.getSubscription();
            await sub?.unsubscribe();
          } catch {
            // ignore
          }
        }
        await clearPushToken().catch(() => {});
      }
      // Server-side logout (best effort): revokes the refresh token,
      // denylists the access jti, and deactivates pushToken even when JWT expired.
      if (stale?.token || stale?.refreshToken) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 4000);
          try {
            await fetch(`${API_BASE_URL}/auth/logout`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(stale.token ? { Authorization: `Bearer ${stale.token}` } : {}),
              },
              body: JSON.stringify({
                ...(stale.refreshToken ? { refreshToken: stale.refreshToken } : {}),
                ...(pushToken ? { pushToken } : {}),
              }),
              signal: ctrl.signal,
            });
          } finally {
            clearTimeout(t);
          }
        } catch {
          // Offline logout still clears the local session below.
        }
      }
      await clearSession();
    } finally {
      setSession(null);
      loggingOutRef.current = false;
    }
  }, []);

  const handleLoginSuccess = useCallback(async (nextSession: Session) => {
    sessionRef.current = nextSession;
    setSession(nextSession);
    try {
      await saveSession(nextSession);
    } catch {
      // Session still works in-memory for this launch.
    }
  }, []);

  const refreshAccessToken = useCallback(async (): Promise<string | null> => {
    if (loggingOutRef.current) return null;
    if (inflightRefreshRef.current) return inflightRefreshRef.current;

    const executeRefresh = async (previousToken?: string): Promise<string | null> => {
      if (loggingOutRef.current) return null;
      const latest = await loadSession().catch(() => null);
      const stale = latest ?? sessionRef.current;
      if (loggingOutRef.current || !stale?.refreshToken) return null;
      if (previousToken && stale.token !== previousToken && !isJwtExpiringSoon(stale.token)) {
        sessionRef.current = stale;
        setSession(stale);
        return stale.token;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: stale.refreshToken }),
          signal: controller.signal,
        });
        if (res.status === 401 || res.status === 400) {
          return null;
        }
        if (!res.ok) {
          throw new RefreshTransientError(`Refresh failed (${res.status})`);
        }
        const payload = (await res.json().catch(() => null)) as any;
        if (!payload?.token || !payload?.user) {
          throw new RefreshTransientError('Invalid refresh response');
        }
        const afterFetch = await loadSession().catch(() => null);
        if (
          loggingOutRef.current ||
          !afterFetch?.refreshToken ||
          afterFetch.refreshToken !== stale.refreshToken
        ) {
          void fetch(`${API_BASE_URL}/auth/logout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${payload.token}` },
            body: JSON.stringify(payload.refreshToken ? { refreshToken: payload.refreshToken } : {}),
          }).catch(() => {});
          return null;
        }
        const next: Session = {
          token: String(payload.token),
          refreshToken: payload.refreshToken ? String(payload.refreshToken) : stale.refreshToken,
          user: payload.user,
        };
        sessionRef.current = next;
        setSession(next);
        try {
          await saveSession(next);
        } catch (err) {
          console.warn('saveSession failed after refresh:', err instanceof Error ? err.message : err);
        }
        return next.token;
      } catch (err) {
        if (err instanceof RefreshTransientError) throw err;
        throw new RefreshTransientError(
          err instanceof Error ? err.message : 'Network error during refresh',
        );
      } finally {
        clearTimeout(timer);
      }
    };

    const prevToken = sessionRef.current?.token;
    const run = (
      Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.locks?.request
        ? navigator.locks.request('hepziba-patient-auth-refresh', () => executeRefresh(prevToken))
        : executeRefresh(prevToken)
    ).finally(() => {
      inflightRefreshRef.current = null;
    });
    inflightRefreshRef.current = run;
    return run;
  }, []);

  // Wire the shared fetch client to the current token + global 401 logout.
  useEffect(() => {
    configureApiClient({
      getToken: () => sessionRef.current?.token ?? null,
      onUnauthorized: () => {
        // Fire-and-forget; guard against logout loops when already logged out.
        if (sessionRef.current && !loggingOutRef.current) void handleLogout();
      },
      refreshAccess: refreshAccessToken,
    });
  }, [handleLogout, refreshAccessToken]);

  // Restore persisted session once on launch, proactively refreshing an
  // expired/expiring access token before child screens fire requests.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const stored = await loadSession();
        if (!cancelled && stored?.token) {
          sessionRef.current = stored;
          let activeSession = stored;
          if (stored.refreshToken && isJwtExpiringSoon(stored.token)) {
            try {
              const fresh = await refreshAccessToken();
              if (!fresh && !cancelled) {
                // Refresh token was definitively rejected -> clear stale session.
                await clearSession().catch(() => {});
                sessionRef.current = null;
                setSession(null);
                return;
              }
              if (sessionRef.current) activeSession = sessionRef.current;
            } catch {
              // Offline / transient error: keep persisted session and let UI show offline state.
            }
          }
          if (!cancelled) setSession(activeSession);
          // Token present but cached user unusable (e.g. JSON corrupt / legacy
          // placeholder) -> hydrate the real patient via /patients/me.
          if (!cancelled && activeSession.user.id === 0) {
            try {
              const me = await apiGet<any>('/patients/me');
              const meUser: User = {
                id: Number(me?.id ?? 0),
                name: String(me?.name ?? activeSession.user.name ?? ''),
                email: String(me?.email ?? activeSession.user.email ?? ''),
                role: (me?.role as User['role']) ?? activeSession.user.role,
              };
              const next: Session = {
                token: sessionRef.current?.token ?? activeSession.token,
                refreshToken: sessionRef.current?.refreshToken ?? activeSession.refreshToken,
                user: meUser,
              };
              sessionRef.current = next;
              if (!cancelled) setSession(next);
              try {
                await saveSession(next);
              } catch {
                // In-memory session still works for this launch.
              }
            } catch {
              // Keep the placeholder; data calls will surface the error.
            }
          }
        }
      } catch {
        if (!cancelled) setRestoreError('Could not restore your session.');
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshAccessToken]);

  // Proactively refresh expiring access token when returning to foreground so
  // resumed sessions stay seamlessly logged in across idle periods.
  useEffect(() => {
    const refreshIfNeeded = () => {
      const cur = sessionRef.current;
      if (!cur?.token || !cur.refreshToken) return;
      if (isJwtExpiringSoon(cur.token)) {
        void refreshAccessToken()
          .then((fresh) => {
            if (!fresh && sessionRef.current && !loggingOutRef.current) {
              void handleLogout();
            }
          })
          .catch(() => {
            // Keep session on transient/offline error.
          });
      }
    };

    if (Platform.OS === 'web') {
      if (typeof document === 'undefined') return;
      const onVisibilityChange = () => {
        if (document.visibilityState === 'visible') refreshIfNeeded();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') refreshIfNeeded();
    });
    return () => sub.remove();
  }, [handleLogout, refreshAccessToken]);

  if (!fontsLoaded || restoring) {
    return (
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: COLOR.background,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ActivityIndicator color={COLOR.primary} />
        <Text style={{ marginTop: 12, color: COLOR.primary }}>
          {restoring ? 'Restoring your session...' : 'Loading app...'}
        </Text>
        {!!restoreError && (
          <Text style={{ marginTop: 8, color: COLOR.text }}>{restoreError}</Text>
        )}
      </SafeAreaView>
    );
  }

  return (
    <NavigationContainer>
      <PaperProvider theme={paperTheme}>
        <View style={{ flex: 1, backgroundColor: COLOR.background }}>
          <StatusBar style="dark" />
          {session ? (
            <PatientHomeScreen
              user={session.user}
              onLogout={() => void handleLogout()}
              pwaUpdateAvailable={pwaUpdateAvailable}
              onApplyPwaUpdate={applyPwaUpdate}
              deferredPwaInstallPrompt={deferredPwaInstallPrompt}
              onPwaInstallPromptConsumed={clearDeferredInstallPrompt}
              onOpenPwaInstallGuide={() => setInstallGuideOpen(true)}
            />
          ) : (
            <AuthScreen
              onLoginSuccess={(s) => void handleLoginSuccess(s)}
              onOpenPwaInstallGuide={() => setInstallGuideOpen(true)}
            />
          )}
          <PwaInstallPrompt
            deferredPrompt={deferredPwaInstallPrompt}
            onPromptConsumed={clearDeferredInstallPrompt}
            forceOpen={installGuideOpen}
            onCloseForceOpen={() => setInstallGuideOpen(false)}
          />
        </View>
      </PaperProvider>
    </NavigationContainer>
  );
}
