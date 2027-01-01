import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button } from 'react-native-paper';
import { COLOR, FONT, RADIUS, SPACING } from '../../theme';

const DISMISS_STORAGE_KEY = 'hepziba_pwa_install_dismissed_at';
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type WebPlatformKind =
  | 'ios-safari'
  | 'ios-other'
  | 'android-samsung'
  | 'android-firefox'
  | 'android-chromium'
  | 'macos-safari'
  | 'desktop-firefox'
  | 'desktop-chromium';

export function isStandalonePwa(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const nav = navigator as any;
  if (nav?.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches
    );
  }
  return false;
}

export function detectWebPlatform(): WebPlatformKind {
  if (typeof navigator === 'undefined') return 'desktop-chromium';
  const ua = navigator.userAgent || '';
  const lower = ua.toLowerCase();
  const isIos =
    /ipad|iphone|ipod/.test(lower) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);

  if (isIos) {
    const isNonSafariIos = /crios|fxios|edgios|opios|duckduckgo/.test(lower);
    return isNonSafariIos ? 'ios-other' : 'ios-safari';
  }

  const isAndroid = /android/.test(lower);
  if (isAndroid) {
    if (/samsungbrowser/.test(lower)) return 'android-samsung';
    if (/firefox/.test(lower)) return 'android-firefox';
    return 'android-chromium';
  }

  if (/firefox/.test(lower)) return 'desktop-firefox';
  const isMac = /macintosh|mac os x/.test(lower);
  const isSafari = /safari/.test(lower) && !/chrome|chromium|crios|edg|opr|brave/.test(lower);
  if (isMac && isSafari) return 'macos-safari';

  return 'desktop-chromium';
}

function wasRecentlyDismissed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage?.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

function markDismissed(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
  } catch {
    // ignore storage errors
  }
}

type Props = {
  deferredPrompt: any;
  onPromptConsumed: () => void;
  forceOpen?: boolean;
  onCloseForceOpen?: () => void;
  onInstalled?: () => void;
};

export default function PwaInstallPrompt({
  deferredPrompt,
  onPromptConsumed,
  forceOpen = false,
  onCloseForceOpen,
  onInstalled,
}: Props) {
  const [visible, setVisible] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const platformKind = useMemo(() => detectWebPlatform(), []);
  const onPromptConsumedRef = useRef(onPromptConsumed);
  onPromptConsumedRef.current = onPromptConsumed;
  const onInstalledRef = useRef(onInstalled);
  onInstalledRef.current = onInstalled;

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const checkStandalone = () => {
      const next = isStandalonePwa();
      setStandalone(next);
      if (next) setVisible(false);
    };
    checkStandalone();

    const onAppInstalled = () => {
      setStandalone(true);
      setVisible(false);
      onPromptConsumedRef.current();
      onInstalledRef.current?.();
    };
    window.addEventListener('appinstalled', onAppInstalled);

    let timer: ReturnType<typeof setTimeout> | null = null;
    if (!isStandalonePwa() && !wasRecentlyDismissed()) {
      timer = setTimeout(() => {
        if (!isStandalonePwa()) setVisible(true);
      }, 600);
    }

    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (deferredPrompt && !standalone && !wasRecentlyDismissed()) {
      setVisible(true);
    }
  }, [deferredPrompt, standalone]);

  useEffect(() => {
    if (Platform.OS === 'web' && forceOpen && !standalone) {
      setErrorMsg('');
      setCopiedLink(false);
      setVisible(true);
    }
  }, [forceOpen, standalone]);

  if (Platform.OS !== 'web' || standalone || !visible) {
    return null;
  }

  const closePopup = (persistDismiss: boolean) => {
    if (persistDismiss) markDismissed();
    setVisible(false);
    onCloseForceOpen?.();
  };

  const handleNativeInstall = async () => {
    if (!deferredPrompt) return;
    setInstalling(true);
    setErrorMsg('');
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      onPromptConsumed();
      if (choice?.outcome === 'accepted') {
        setStandalone(true);
        setVisible(false);
        onCloseForceOpen?.();
        onInstalled?.();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not open the browser install dialog.');
    } finally {
      setInstalling(false);
    }
  };

  const handleCopyLink = async () => {
    if (typeof window === 'undefined' || !navigator?.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
    } catch {
      setErrorMsg('Copy the URL from the address bar and open it in Safari.');
    }
  };

  const copy = (() => {
    if (deferredPrompt) {
      return {
        title: 'Install Hepziba App',
        subtitle: 'Install on your home screen for one-tap access and instant visit notifications.',
        steps: [] as string[],
      };
    }
    switch (platformKind) {
      case 'ios-safari':
        return {
          title: 'Install Hepziba on iPhone / iPad',
          subtitle: 'Install to your Home Screen to enable visit notifications and full-screen access.',
          steps: [
            '1. Tap the Share button (square with upward arrow) in Safari.',
            '2. Scroll down and tap "Add to Home Screen".',
            '3. Tap "Add", then open Hepziba from your Home Screen.',
          ],
        };
      case 'ios-other':
        return {
          title: 'Open in Safari to Install',
          subtitle: 'Apple only allows app installation and push notifications from Safari on iPhone/iPad.',
          steps: [
            '1. Copy this page link and open it in Safari.',
            '2. Tap Share (square with upward arrow) → "Add to Home Screen".',
            '3. Open Hepziba from your Home Screen and allow notifications.',
          ],
        };
      case 'android-samsung':
        return {
          title: 'Install Hepziba on Samsung Internet',
          subtitle: 'Add Hepziba to your home screen for quick access and visit alerts.',
          steps: [
            '1. Tap the menu icon (≡) at the bottom right.',
            '2. Tap "Add page to" → "Home screen".',
          ],
        };
      case 'android-firefox':
        return {
          title: 'Install Hepziba on Firefox',
          subtitle: 'Add Hepziba to your home screen for quick access and visit alerts.',
          steps: [
            '1. Tap the menu icon (⋮) in Firefox.',
            '2. Tap "Install" (or "Add app to Home screen").',
          ],
        };
      case 'android-chromium':
        return {
          title: 'Install Hepziba on Android',
          subtitle: 'Add Hepziba to your home screen for quick access and visit alerts.',
          steps: [
            '1. Tap the browser menu (⋮) in the top right.',
            '2. Tap "Install app" or "Add to Home screen".',
          ],
        };
      case 'macos-safari':
        return {
          title: 'Install Hepziba on Mac',
          subtitle: 'Add Hepziba to your Dock for quick access and visit alerts.',
          steps: [
            '1. In Safari, click File → "Add to Dock" (or click Share → "Add to Dock").',
          ],
        };
      case 'desktop-firefox':
        return {
          title: 'Install Hepziba Desktop App',
          subtitle: 'Firefox Desktop does not support installing web apps directly.',
          steps: [
            'Open this site in Google Chrome or Microsoft Edge to install Hepziba as an app.',
          ],
        };
      default:
        return {
          title: 'Install Hepziba App',
          subtitle: 'Install Hepziba on your device for quick access and visit alerts.',
          steps: [
            'Click the Install icon in the address bar (or open browser menu ⋮ → "Install Hepziba").',
          ],
        };
    }
  })();

  return (
    <View
      style={styles.backdrop}
      accessibilityRole="none"
      {...(Platform.OS === 'web' ? ({ role: 'dialog', 'aria-modal': 'true' } as any) : {})}
    >
      <View style={styles.card}>
          <View style={styles.headerRow}>
            <View style={styles.iconBadge}>
              <Ionicons name="download-outline" size={22} color="#0f4c81" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{copy.title}</Text>
            </View>
            <Pressable
              onPress={() => closePopup(true)}
              accessibilityLabel="Close install popup"
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={20} color="#64748b" />
            </Pressable>
          </View>

          <Text style={styles.subtitle}>{copy.subtitle}</Text>

          {copy.steps.length > 0 && (
            <View style={styles.stepsBox}>
              {copy.steps.map((step) => (
                <Text key={step} style={styles.stepText}>
                  {step}
                </Text>
              ))}
            </View>
          )}

          {!!errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}

          <View style={styles.actionsRow}>
            <Button
              mode="text"
              onPress={() => closePopup(true)}
              labelStyle={styles.dismissLabel}
            >
              Not now
            </Button>

            {deferredPrompt ? (
              <Button
                mode="contained"
                buttonColor="#0f4c81"
                loading={installing}
                disabled={installing}
                onPress={() => void handleNativeInstall()}
                labelStyle={styles.installLabel}
              >
                Install App
              </Button>
            ) : platformKind === 'ios-other' ? (
              <Button
                mode="contained"
                buttonColor="#0f4c81"
                onPress={() => void handleCopyLink()}
                labelStyle={styles.installLabel}
              >
                {copiedLink ? 'Link Copied!' : 'Copy Link for Safari'}
              </Button>
            ) : (
              <Button
                mode="contained"
                buttonColor="#0f4c81"
                onPress={() => closePopup(true)}
                labelStyle={styles.installLabel}
              >
                Got it
              </Button>
            )}
          </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...(Platform.OS === 'web'
      ? ({
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 99999,
        } as any)
      : {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 99999,
        }),
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.l,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: COLOR.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.l,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.s,
    marginBottom: SPACING.s,
  },
  iconBadge: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#e0f2fe',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: FONT.bold,
    fontSize: 17,
    color: COLOR.text,
  },
  closeBtn: {
    padding: 4,
  },
  subtitle: {
    fontFamily: FONT.regular,
    fontSize: 13,
    color: '#475569',
    lineHeight: 19,
    marginBottom: SPACING.m,
  },
  stepsBox: {
    backgroundColor: '#f8fafc',
    borderRadius: RADIUS.md,
    padding: SPACING.m,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 6,
    marginBottom: SPACING.m,
  },
  stepText: {
    fontFamily: FONT.medium,
    fontSize: 13,
    color: '#1e293b',
    lineHeight: 19,
  },
  errorText: {
    fontFamily: FONT.regular,
    fontSize: 12,
    color: '#dc2626',
    marginBottom: SPACING.s,
  },
  actionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: SPACING.s,
  },
  dismissLabel: {
    fontFamily: FONT.medium,
    fontSize: 13,
    color: '#64748b',
  },
  installLabel: {
    fontFamily: FONT.bold,
    fontSize: 13,
    color: '#ffffff',
  },
});
