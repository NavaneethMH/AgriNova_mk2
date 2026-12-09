import { OAUTH_STATE_COOKIE, encodeOAuthState } from "@shared/const";

export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

// Start the Manus OAuth login. Call this from an event handler or effect at the
// moment you want to navigate, e.g. `onClick={() => startLogin()}`.
//
// It has SIDE EFFECTS — it mints a one-time nonce, writes the __Host- state
// cookie, and navigates immediately — so the cookie nonce always matches the
// `state` it sends. Do NOT call it during render (no `href={startLogin()}` /
// `loginUrl={...}`): each call overwrites the cookie, so a stray render-phase
// call would desync it from an in-flight login and the callback would reject it
// with "invalid oauth state". It returns void by design, so there is no URL to
// stash across renders.
let loginNotConfiguredShown = false;

export const startLogin = () => {
  const oauthPortalUrl = import.meta.env.VITE_OAUTH_PORTAL_URL;
  // Running locally without the Manus OAuth portal: use the local dev sign-in
  // page (only exists when the server runs with LOCAL_DEV_LOGIN=true).
  if (!oauthPortalUrl && import.meta.env.DEV) {
    if (window.location.pathname !== "/api/dev/login") window.location.href = "/api/dev/login";
    return;
  }
  if (!oauthPortalUrl || !import.meta.env.VITE_APP_ID) {
    // Without these the login URL would be "undefined/app-auth": the browser
    // throws and the button silently does nothing. Say what's wrong instead.
    console.error("[Login] VITE_OAUTH_PORTAL_URL and VITE_APP_ID must be set to sign in.");
    if (loginNotConfiguredShown) return;
    loginNotConfiguredShown = true;
    window.alert("Sign-in is not configured on this server yet (missing VITE_OAUTH_PORTAL_URL / VITE_APP_ID). Please contact the site administrator.");
    return;
  }
  const appId = import.meta.env.VITE_APP_ID;
  const redirectUri = `${window.location.origin}/api/oauth/callback`;

  const nonce = crypto.randomUUID();
  document.cookie = `${OAUTH_STATE_COOKIE}=${nonce}; Path=/; Max-Age=600; SameSite=None; Secure`;
  const state = encodeOAuthState({ redirectUri, nonce });

  const url = new URL(`${oauthPortalUrl}/app-auth`);
  url.searchParams.set("appId", appId);
  url.searchParams.set("redirectUri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("type", "signIn");

  window.location.href = url.toString();
};
