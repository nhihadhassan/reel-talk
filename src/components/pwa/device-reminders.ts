import { removeDeviceAction, saveDeviceAction } from '@/server/actions/reminders';

/**
 * Reminders on this device: what it can do, and switching them on and off.
 * The browser keeps the subscription; we remember here who switched it on, so
 * nobody else who signs in on this device gets their reminders.
 */
export type DeviceState = 'unsupported' | 'install' | 'blocked' | 'off' | 'on';

const OWNER_KEY = 'reel-talk-reminders-owner';
const DISMISSED_KEY = 'reel-talk-reminders-dismissed';
const SYNCED_KEY = 'reel-talk-reminders-synced';

/** Private browsing can refuse storage. Then the device simply is not remembered. */
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // See above.
  }
}

export const promptDismissed = () => stored(DISMISSED_KEY) !== null;
export const dismissPrompt = () => store(DISMISSED_KEY, '1');

function isAppleTouchDevice(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function deviceState(userId: string): Promise<DeviceState> {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    // An iPhone offers this only to apps on the Home Screen.
    return isAppleTouchDevice() && !window.matchMedia('(display-mode: standalone)').matches ? 'install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted' || stored(OWNER_KEY) !== userId) return 'off';
  return (await subscription()) ? 'on' : 'off';
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

function usesKey(existing: PushSubscription, key: Uint8Array): boolean {
  const current = existing.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

async function register(userId: string, publicKey: string): Promise<string | null> {
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  const { pushManager } = await navigator.serviceWorker.ready;
  const key = keyBytes(publicKey);
  let current = await pushManager.getSubscription();
  if (current && !usesKey(current, key)) {
    await current.unsubscribe();
    current = null;
  }
  current ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = current.toJSON();
  const saved = await saveDeviceAction({
    endpoint: endpoint ?? '',
    p256dh: keys?.p256dh ?? '',
    auth: keys?.auth ?? '',
  });
  if (!saved.ok) return saved.error;
  store(OWNER_KEY, userId);
  return null;
}

/** Call straight from a tap: browsers only show the permission question then. Returns what went wrong. */
export async function turnOn(userId: string, publicKey: string): Promise<string | null> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'Notifications are blocked for Reel Talk on this device.';
  if (permission !== 'granted') return 'Allow notifications to get reminders here.';
  try {
    return await register(userId, publicKey);
  } catch {
    return 'This browser could not turn on reminders. Try again, or use another browser.';
  }
}

export async function turnOff(): Promise<string | null> {
  const current = await subscription();
  store(OWNER_KEY, null);
  if (!current) return null;
  const removed = await removeDeviceAction(current.endpoint);
  await current.unsubscribe().catch(() => false);
  return removed.ok ? null : removed.error;
}

export async function deviceAddress(): Promise<string | null> {
  return (await subscription())?.endpoint ?? null;
}

/**
 * Once per visit: ties this device to the current sign-in, or lets go of it
 * when somebody else has signed in here.
 */
export async function keepInStep(userId: string, publicKey: string): Promise<void> {
  const owner = stored(OWNER_KEY);
  if (!owner || !('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return;
  if (owner !== userId) {
    store(OWNER_KEY, null);
    await (await subscription())?.unsubscribe();
    return;
  }
  if (Notification.permission !== 'granted' || sessionStorage.getItem(SYNCED_KEY) === userId) return;
  if (!(await register(userId, publicKey))) sessionStorage.setItem(SYNCED_KEY, userId);
}
