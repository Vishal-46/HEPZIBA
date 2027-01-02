import { Platform, Linking } from 'react-native';
import { apiGet, apiPost, apiRequest } from './apiClient';
import { savePushToken as persistPushToken, loadPushToken, clearPushToken } from './tokenStore';
import { ensureWebServiceWorker } from './webServiceWorker';

// Foreground presentation: show a banner and play sound even while the app is open.
let handlerSet = false;
export async function ensureHandler() {
  if (handlerSet || Platform.OS === 'web') return;
  try {
    const Notifications = await import('expo-notifications');
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPresentAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    handlerSet = true;
  } catch (e) {
    console.warn('ensureHandler could not initialize:', e);
  }
}

// Ensure handler is initialized early on native platforms
if (Platform.OS !== 'web') {
  void ensureHandler();
}

export type PushRegistrationResult = {
  success: boolean;
  token: string | null;
  permissionStatus: string;
  errorMessage?: string;
  requiresInstallOnIos?: boolean;
};

function isIosBrowserNotStandalone(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const standalone = Boolean((navigator as any).standalone) ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
  return !standalone;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function checkNotificationPermission(): Promise<{
  granted: boolean;
  status: string;
  requiresInstallOnIos?: boolean;
  errorMessage?: string;
}> {
  if (Platform.OS === 'web') {
    if (isIosBrowserNotStandalone()) {
      return {
        granted: false,
        status: 'ios-browser',
        requiresInstallOnIos: true,
        errorMessage:
          'On iPhone/iPad, open in Safari, tap Share → Add to Home Screen, then open the installed app to enable alerts.',
      };
    }
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return {
        granted: false,
        status: 'unavailable',
        errorMessage: 'Push notifications are not supported in this browser.',
      };
    }
    const status = Notification.permission;
    return {
      granted: status === 'granted',
      status,
      errorMessage:
        status === 'denied'
          ? 'Notification permission is blocked in browser settings. Enable it and tap Refresh.'
          : undefined,
    };
  }
  try {
    const Notifications = await import('expo-notifications');
    const { status } = await Notifications.getPermissionsAsync();
    return { granted: status === 'granted', status };
  } catch {
    return { granted: false, status: 'unavailable' };
  }
}

export async function openNotificationSettings(): Promise<void> {
  try {
    if (Platform.OS === 'android' || Platform.OS === 'ios') {
      await Linking.openSettings();
    }
  } catch (e) {
    console.warn('Could not open settings:', e);
  }
}

async function registerWebPushToken(): Promise<PushRegistrationResult> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { success: false, token: null, permissionStatus: 'unavailable' };
  }
  if (isIosBrowserNotStandalone()) {
    return {
      success: false,
      token: null,
      permissionStatus: 'ios-browser',
      requiresInstallOnIos: true,
      errorMessage: 'On iPhone, tap Share → Add to Home Screen, then open the installed app to enable push notifications.',
    };
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return {
      success: false,
      token: null,
      permissionStatus: 'unsupported',
      errorMessage: 'Push notifications are not supported in this browser.',
    };
  }

  let perm = Notification.permission;
  if (perm === 'default') {
    perm = await Notification.requestPermission();
  }
  if (perm !== 'granted') {
    return {
      success: false,
      token: null,
      permissionStatus: perm,
      errorMessage: 'Notification permission is blocked in browser settings. Enable it and tap Refresh.',
    };
  }

  const reg = await ensureWebServiceWorker();
  if (!reg || !reg.pushManager) {
    return {
      success: false,
      token: null,
      permissionStatus: 'unavailable',
      errorMessage: 'Service worker is not ready yet. Reload the app and try again.',
    };
  }

  const { publicKey } = await apiGet<{ publicKey: string }>('/patients/push-public-key');
  if (!publicKey) {
    return {
      success: false,
      token: null,
      permissionStatus: perm,
      errorMessage: 'Server Web Push key is not configured.',
    };
  }

  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    try {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
      });
    } catch (subErr: any) {
      const rawMsg = String(subErr?.message || '');
      const isBrave = Boolean((navigator as any).brave);
      return {
        success: false,
        token: null,
        permissionStatus: perm,
        errorMessage: isBrave
          ? 'In Brave, enable Settings → Privacy and security → "Use Google services for push messaging", then tap Enable.'
          : /push service error/i.test(rawMsg)
            ? 'Browser push service is unavailable (check browser push settings or network/VPN) and try again.'
            : rawMsg || 'Could not subscribe to browser push notifications.',
      };
    }
  } else {
    try {
      const existingKey = subscription.options?.applicationServerKey;
      const expectedKey = urlBase64ToUint8Array(publicKey);
      if (existingKey && existingKey.byteLength === expectedKey.byteLength) {
        const existingBytes = new Uint8Array(existingKey);
        const mismatch = existingBytes.some((b, idx) => b !== expectedKey[idx]);
        if (mismatch) {
          await subscription.unsubscribe();
          subscription = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: expectedKey as unknown as BufferSource,
          });
        }
      }
    } catch {
      // Keep existing subscription if options inspection is unsupported.
    }
  }

  const serialized = JSON.stringify(subscription.toJSON());
  await apiPost('/patients/push-token', {
    token: serialized,
    platform: 'web',
  });
  await persistPushToken(serialized);

  return {
    success: true,
    token: serialized,
    permissionStatus: 'granted',
  };
}

export async function registerPushToken(): Promise<PushRegistrationResult> {
  try {
    if (Platform.OS === 'web') {
      return await registerWebPushToken();
    }
    await ensureHandler();

    const Notifications = await import('expo-notifications');
    const existing = await Notifications.getPermissionsAsync();
    let isGranted = Boolean(existing.granted || existing.status === 'granted');
    let finalStatus = existing.status;
    if (!isGranted) {
      const requested = await Notifications.requestPermissionsAsync();
      finalStatus = requested.status;
      isGranted = Boolean(requested.granted || requested.status === 'granted');
    }

    if (!isGranted) {
      console.warn('Notification permission not granted:', finalStatus);
      return {
        success: false,
        token: null,
        permissionStatus: finalStatus,
        errorMessage: 'Notification permission is disabled in phone settings. Please enable it and tap Refresh.',
      };
    }

    if (Platform.OS === 'android') {
      try {
        await Notifications.setNotificationChannelAsync('default', {
          name: 'Visit updates',
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#0ea5e9',
          enableVibrate: true,
          enableLights: true,
          showBadge: true,
        });
      } catch (chanErr: any) {
        console.warn('setNotificationChannelAsync notice:', chanErr?.message);
      }
    }

    const Constants = (await import('expo-constants')).default;
    const projectId =
      (Constants.expoConfig?.extra as any)?.eas?.projectId ??
      (Constants as any).easConfig?.projectId ??
      'd9eccdd8-3b4e-4a8d-8728-56d779c7fa1b';

    let tokenResponse = null;
    try {
      tokenResponse = await Notifications.getExpoPushTokenAsync({ projectId });
    } catch (easErr: any) {
      console.warn('getExpoPushTokenAsync with projectId error, retrying without:', easErr?.message);
      try {
        tokenResponse = await Notifications.getExpoPushTokenAsync();
      } catch (fallbackErr: any) {
        console.error('All getExpoPushTokenAsync attempts failed:', fallbackErr);
        return {
          success: false,
          token: null,
          permissionStatus: finalStatus,
          errorMessage: `Push token error: ${fallbackErr?.message || easErr?.message}`,
        };
      }
    }

    const expoToken = tokenResponse?.data;
    if (!expoToken) {
      console.warn('No Expo push token obtained');
      return {
        success: false,
        token: null,
        permissionStatus: finalStatus,
        errorMessage: 'Failed to retrieve push token from notification service',
      };
    }

    await apiPost('/patients/push-token', {
      token: expoToken,
      platform: Platform.OS,
    });
    await persistPushToken(expoToken);

    console.log('Push token registered successfully');

    return {
      success: true,
      token: expoToken,
      permissionStatus: finalStatus,
    };
  } catch (e: any) {
    console.warn('registerPushToken error:', e?.message ?? e);
    return {
      success: false,
      token: null,
      permissionStatus: 'error',
      errorMessage: e?.message || 'Unknown error occurred while registering push token',
    };
  }
}

export async function addNotificationReceivedListener(
  cb: (notification: any) => void,
): Promise<{ remove(): void }> {
  if (Platform.OS === 'web') {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return { remove() {} };
    }
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'HEPZIBA_PUSH_RECEIVED') {
        cb({
          request: {
            content: {
              title: event.data.title,
              body: event.data.body,
              data: event.data.data,
            },
          },
        });
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return {
      remove() {
        navigator.serviceWorker.removeEventListener('message', onMessage);
      },
    };
  }
  try {
    await ensureHandler();
    const Notifications = await import('expo-notifications');
    return Notifications.addNotificationReceivedListener(cb);
  } catch {
    return { remove() {} };
  }
}

export async function addNotificationResponseReceivedListener(
  cb: (response: any) => void,
): Promise<{ remove(): void }> {
  if (Platform.OS === 'web') {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return { remove() {} };
    }
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'HEPZIBA_NOTIFICATION_CLICK') {
        cb({
          notification: {
            request: {
              identifier: event.data.id || `web-${Date.now()}`,
              content: {
                data: event.data.data || {},
              },
            },
          },
        });
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return {
      remove() {
        navigator.serviceWorker.removeEventListener('message', onMessage);
      },
    };
  }
  try {
    await ensureHandler();
    const Notifications = await import('expo-notifications');
    return Notifications.addNotificationResponseReceivedListener(cb);
  } catch {
    return { remove() {} };
  }
}

/**
 * Returns the notification the app was launched from, if any.
 */
export async function getInitialNotificationResponse(): Promise<any | null> {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return null;
    try {
      const params = new URLSearchParams(window.location.search);
      const rawId = params.get('appointmentId');
      if (rawId && Number(rawId) > 0) {
        const id = Number(rawId);
        // Clean the query param so refresh doesn't re-trigger navigation.
        params.delete('appointmentId');
        const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
        return {
          notification: {
            request: {
              identifier: `web-init-${id}`,
              content: { data: { appointmentId: id } },
            },
          },
        };
      }
    } catch {
      // ignore
    }
    return null;
  }
  try {
    const Notifications = await import('expo-notifications');
    if (typeof Notifications.getLastNotificationResponseAsync !== 'function') return null;
    return await Notifications.getLastNotificationResponseAsync();
  } catch {
    return null;
  }
}

/**
 * Deactivates this device's push token for the signed-in account.
 */
export async function unregisterPushToken(): Promise<boolean> {
  try {
    const token = await loadPushToken();
    await apiRequest('/patients/push-token', {
      method: 'DELETE',
      json: token ? { token } : {},
    });
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('/').catch(() => null);
      const sub = await reg?.pushManager?.getSubscription().catch(() => null);
      await sub?.unsubscribe().catch(() => {});
    }
    await clearPushToken();
    return true;
  } catch (e: any) {
    console.warn('unregisterPushToken error:', e?.message ?? e);
    return false;
  }
}

/**
 * Triggers an immediate local test notification on device or PWA.
 */
export async function sendLocalTestNotification(
  title = 'Hepziba Clinic',
  body = 'Test Notification: Visit notifications are configured and working properly!',
): Promise<boolean> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') {
        return false;
      }
      const reg = await ensureWebServiceWorker().catch(() => null);
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          data: { test: true },
        });
        return true;
      }
      new Notification(title, { body, icon: '/icons/icon-192.png' });
      return true;
    }
    await ensureHandler();
    const Notifications = await import('expo-notifications');
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: 'default',
        data: { test: true },
      },
      trigger: { channelId: 'default' },
    });
    console.log('Local test notification triggered.');
    return true;
  } catch (e) {
    console.warn('sendLocalTestNotification error:', e);
    return false;
  }
}

/**
 * Triggers a backend-initiated push notification through the server -> Expo / Web Push pipeline.
 */
export async function testServerPush(): Promise<{ success: boolean; message: string }> {
  try {
    const data = await apiPost<{ message?: string }>('/patients/test-push');
    return {
      success: true,
      message: data?.message || 'Test notification sent from server!',
    };
  } catch (e: any) {
    return {
      success: false,
      message: e?.message || 'Network error reaching Hepziba server',
    };
  }
}
