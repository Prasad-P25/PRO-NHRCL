import { useAuthStore } from '@/store/authStore';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api/v1';

// Light throttle so a render loop / repeated failure can't flood the recorder.
let lastReportAt = 0;

/**
 * Report a frontend crash to the built-in error recorder. Uses fetch (NOT the
 * axios instance) so a crash inside the api layer can't recurse, and never throws.
 */
export function reportClientError(message: string, stack?: string) {
  try {
    const now = Date.now();
    if (now - lastReportAt < 1000) return;
    lastReportAt = now;

    const token = useAuthStore.getState().token;
    fetch(`${API_BASE_URL}/errors/client`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        message: String(message ?? 'Unknown error').slice(0, 4000),
        stack: stack ? String(stack).slice(0, 8000) : undefined,
        url: window.location.href,
        userAgent: navigator.userAgent,
      }),
      keepalive: true,
    }).catch(() => {
      /* recorder is best-effort */
    });
  } catch {
    /* never throw from the reporter */
  }
}
