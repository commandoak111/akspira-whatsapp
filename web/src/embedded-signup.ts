/**
 * Meta Embedded Signup browser helpers (Stage 4).
 *
 * Flow: load Meta JS SDK -> FB.login(config_id, response_type=code,
 * extras.sessionInfoVersion=3) -> popup returns a short-lived `code` in the
 * FB.login callback AND a WA_EMBEDDED_SIGNUP postMessage with sessionInfo
 * (waba_id, phone_number_id) -> POST both to our backend
 * /projects/:id/onboarding/complete -> poll onboarding status.
 *
 * Pure helpers (parsing + state machine) are unit-tested with node:test.
 * No app id / config id is hard-coded: both come from GET /onboarding/config.
 */

export interface SignupConfig {
  appId: string | null;
  configId: string | null;
  graphVersion: string;
  configured: boolean;
  webhookUrl: string | null;
}

export interface EmbeddedSignupSession {
  wabaId?: string;
  phoneNumberId?: string;
  businessId?: string;
}

export type EmbeddedSignupEvent =
  | { kind: 'finish'; session: EmbeddedSignupSession }
  | { kind: 'cancel'; step?: string }
  | { kind: 'error'; message: string }
  | { kind: 'unknown' };

/**
 * Parse the window 'message' payload Meta sends during embedded signup.
 * Accepts the raw string form (JSON) or an already-parsed object.
 * Only WA_EMBEDDED_SIGNUP messages are recognised; anything else is unknown
 * (the page receives other postMessages — never treat them as signup data).
 */
export function parseEmbeddedSignupMessage(data: unknown): EmbeddedSignupEvent {
  let obj: Record<string, unknown> | null = null;
  if (typeof data === 'string') {
    try { obj = JSON.parse(data) as Record<string, unknown>; } catch { return { kind: 'unknown' }; }
  } else if (data && typeof data === 'object') {
    obj = data as Record<string, unknown>;
  }
  if (!obj || obj.type !== 'WA_EMBEDDED_SIGNUP') return { kind: 'unknown' };
  const event = String(obj.event || '').toUpperCase();
  const d = (obj.data && typeof obj.data === 'object' ? obj.data : {}) as Record<string, unknown>;
  if (event === 'FINISH' || event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
    return {
      kind: 'finish',
      session: {
        wabaId: d.waba_id ? String(d.waba_id) : undefined,
        phoneNumberId: d.phone_number_id ? String(d.phone_number_id) : undefined,
        businessId: d.business_id ? String(d.business_id) : undefined,
      },
    };
  }
  if (event === 'CANCEL') return { kind: 'cancel', step: d.current_step ? String(d.current_step) : undefined };
  if (event === 'ERROR') {
    return { kind: 'error', message: String(d.error_message || d.message || 'Embedded signup failed in Meta popup') };
  }
  return { kind: 'unknown' };
}

/** Extract the authorization code from an FB.login callback response. */
export function extractLoginCode(response: unknown): { code?: string; error?: string } {
  const r = (response && typeof response === 'object' ? response : {}) as Record<string, unknown>;
  const auth = (r.authResponse && typeof r.authResponse === 'object' ? r.authResponse : null) as
    Record<string, unknown> | null;
  if (auth?.code) return { code: String(auth.code) };
  if (r.status === 'not_authorized') return { error: 'Meta login was not authorised. Please retry and approve all permissions.' };
  if (r.status === 'unknown' || !auth) return { error: 'Meta login popup was closed before finishing.' };
  return { error: 'Meta login did not return a code. Please retry.' };
}

/** Options object for FB.login embedded signup (config_id flow). */
export function buildFbLoginOptions(configId: string) {
  return {
    config_id: configId,
    response_type: 'code',
    override_default_response_type: true,
    extras: { setup: {}, featureType: '', sessionInfoVersion: '3' },
  };
}

export type SignupPhase =
  | 'idle' | 'loading_sdk' | 'awaiting_login' | 'exchanging'
  | 'polling' | 'complete' | 'error' | 'cancelled';

export interface SignupState {
  phase: SignupPhase;
  code?: string;
  session: EmbeddedSignupSession;
  error?: string;
  pollAttempt: number;
}

export const initialSignupState: SignupState = { phase: 'idle', session: {}, pollAttempt: 0 };

export type SignupAction =
  | { type: 'launch' }
  | { type: 'sdk_ready' }
  | { type: 'sdk_failed'; message: string }
  | { type: 'login_code'; code: string }
  | { type: 'login_error'; message: string }
  | { type: 'session'; session: EmbeddedSignupSession }
  | { type: 'cancelled'; step?: string }
  | { type: 'exchange_started' }
  | { type: 'exchange_done' }
  | { type: 'poll' }
  | { type: 'status'; onboardingStatus: string }
  | { type: 'failed'; message: string }
  | { type: 'reset' };

/** Pure state machine for the Connect WhatsApp button. */
export function signupReducer(state: SignupState, action: SignupAction): SignupState {
  switch (action.type) {
    case 'launch':
      return { phase: 'loading_sdk', session: {}, pollAttempt: 0 };
    case 'sdk_ready':
      return state.phase === 'loading_sdk' ? { ...state, phase: 'awaiting_login' } : state;
    case 'sdk_failed':
      return { ...state, phase: 'error', error: action.message };
    case 'login_code':
      // Code may arrive before or after the sessionInfo postMessage.
      return { ...state, code: action.code, phase: state.session.wabaId ? 'exchanging' : 'awaiting_login' };
    case 'session': {
      const session = { ...state.session, ...action.session };
      return { ...state, session, phase: state.code ? 'exchanging' : state.phase };
    }
    case 'login_error':
      return { ...state, phase: 'error', error: action.message };
    case 'cancelled':
      return { ...state, phase: 'cancelled', error: action.step ? `Cancelled at step: ${action.step}` : 'Signup cancelled' };
    case 'exchange_started':
      return { ...state, phase: 'exchanging' };
    case 'exchange_done':
      return { ...state, phase: 'polling', pollAttempt: 0 };
    case 'poll':
      return { ...state, phase: 'polling', pollAttempt: state.pollAttempt + 1 };
    case 'status':
      if (action.onboardingStatus === 'complete') return { ...state, phase: 'complete', error: undefined };
      if (action.onboardingStatus === 'failed') return { ...state, phase: 'error', error: 'Onboarding failed on the server. Please retry.' };
      return { ...state, phase: 'polling' };
    case 'failed':
      return { ...state, phase: 'error', error: action.message };
    case 'reset':
      return initialSignupState;
    default:
      return state;
  }
}

/** True when we have everything the backend complete endpoint needs. */
export function readyToExchange(state: SignupState): boolean {
  return Boolean(state.code && state.session.wabaId) && state.phase === 'exchanging';
}

export function isTerminalPhase(phase: SignupPhase): boolean {
  return phase === 'complete' || phase === 'error' || phase === 'cancelled';
}

/** Poll backoff: 1s, 2s, 3s … capped at 10s. */
export function pollDelayMs(attempt: number): number {
  return Math.min(10_000, 1000 * (attempt + 1));
}

interface FbSdk {
  init: (opts: Record<string, unknown>) => void;
  login: (cb: (response: unknown) => void, opts: Record<string, unknown>) => void;
}

let sdkPromise: Promise<FbSdk> | null = null;

/**
 * Dynamically load the Meta JS SDK (connect.facebook.net) and FB.init it.
 * Browser-only; unit tests cover the pure helpers above, not this loader.
 */
export function loadFacebookSdk(appId: string, graphVersion: string): Promise<FbSdk> {
  const g = globalThis as unknown as { FB?: FbSdk; fbAsyncInit?: () => void; document?: Document };
  if (g.FB) return Promise.resolve(g.FB);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<FbSdk>((resolve, reject) => {
    if (!g.document) { reject(new Error('Meta SDK can only load in a browser')); return; }
    const timeout = setTimeout(() => reject(new Error('Meta SDK took too long to load. Check your connection and retry.')), 20_000);
    g.fbAsyncInit = () => {
      clearTimeout(timeout);
      try {
        g.FB!.init({ appId, autoLogAppEvents: false, xfbml: false, version: graphVersion });
        resolve(g.FB!);
      } catch (e) { reject(e instanceof Error ? e : new Error('FB.init failed')); }
    };
    const script = g.document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => { clearTimeout(timeout); sdkPromise = null; reject(new Error('Could not load Meta SDK (connect.facebook.net blocked?)')); };
    g.document.body.appendChild(script);
  });
  return sdkPromise;
}

/** Launch FB.login; resolves with code, rejects with a user-readable message. */
export function launchEmbeddedSignup(fb: FbSdk, configId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    fb.login((response) => {
      const { code, error } = extractLoginCode(response);
      if (code) resolve(code);
      else reject(new Error(error || 'Embedded signup did not finish'));
    }, buildFbLoginOptions(configId) as unknown as Record<string, unknown>);
  });
}
