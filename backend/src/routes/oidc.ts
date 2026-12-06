import { Router } from 'express';
import * as oidc from '../lib/oidc';
import { issueAuthCode } from '../lib/authCode';
import pool from '../db/connection';
import { ssoErrorUrl } from '../lib/ssoError';
import { startSsoFlow, ssoFlowBinding } from '../lib/ssoFlow';

// OIDC SSO routes, mounted under /api/admin/oidc.
//
// The flow mirrors CAS on the security-sensitive parts:
//  - authenticate via the IdP, then find the account bound to the IdP subject
//    (iss + sub); on an account's first OIDC login, match it by the verified,
//    lowercased e-mail and bind it to that subject;
//  - unknown users get the SAME "not authorized" error redirect CAS uses
//    (SSO never auto-creates users);
//  - on success we issue a one-time code and redirect with ONLY ?code=...
//    (never a JWT/token/user in the URL).
const router = Router();

function adminPath(): string {
  const frontendUrl = process.env.PUBLIC_URL || 'http://localhost:3001';
  return `${frontendUrl}/admin/`;
}

// GET /api/admin/oidc/login - Begin the OIDC authorization-code flow.
router.get('/login', async (req, res) => {
  if (!oidc.isOidcConfigured()) {
    return res.status(503).json({ error: 'OIDC SSO is not configured' });
  }

  try {
    const { url, state, nonce, codeVerifier } = await oidc.getAuthUrl();
    await oidc.saveOidcFlow({ state, nonce, codeVerifier });
    startSsoFlow(res);
    res.redirect(url);
  } catch (err) {
    console.error('OIDC login error:', err);
    res.redirect(ssoErrorUrl(adminPath(), 'unavailable'));
  }
});

// GET /api/admin/oidc/callback - IdP redirects back here with code + state.
router.get('/callback', async (req, res) => {
  const admin = adminPath();

  // Only finish a sign-in this browser started (lib/ssoFlow.ts).
  const binding = ssoFlowBinding(req);
  if (!binding) {
    return res.redirect(ssoErrorUrl(admin, 'expired'));
  }

  try {
    const state = req.query.state as string | undefined;
    if (!state) {
      return res.redirect(ssoErrorUrl(admin, 'failed'));
    }

    // Consume the flow state atomically. Missing/expired => reject.
    const flow = await oidc.consumeOidcFlow(state);
    if (!flow) {
      return res.redirect(ssoErrorUrl(admin, 'expired'));
    }

    // client.callback validates signature/iss/aud/exp/nonce/state/PKCE and
    // throws on any failure.
    const { email, issuer, subject } = await oidc.handleCallback(req.query as Record<string, string>, flow);

    // Authorization: the user must already exist. An account already bound to
    // this IdP subject wins; otherwise an unbound account with this e-mail is
    // bound now. An account bound to a different subject never matches, so a
    // second IdP user claiming the same e-mail is "not authorized".
    let userResult = await pool.query(
      'SELECT id, email, name, role FROM users WHERE oidc_issuer = $1 AND oidc_subject = $2',
      [issuer, subject]
    );
    if (userResult.rows.length === 0) {
      userResult = await pool.query(
        `UPDATE users SET oidc_issuer = $1, oidc_subject = $2
          WHERE email = $3 AND oidc_subject IS NULL
          RETURNING id, email, name, role`,
        [issuer, subject, email.toLowerCase()]
      );
    }

    if (userResult.rows.length === 0) {
      console.log(`OIDC user ${email} not authorized in HE Status`);
      return res.redirect(ssoErrorUrl(admin, 'not_authorized'));
    }

    const user = userResult.rows[0];
    console.log(`OIDC auth: ${user.email} authenticated`);

    // Issue a one-time code; ONLY the code goes in the URL (never a JWT/user).
    const code = await issueAuthCode(user.id, binding);
    res.redirect(`${admin}?code=${encodeURIComponent(code)}`);
  } catch (err) {
    console.error('OIDC callback error:', err);
    res.redirect(ssoErrorUrl(admin, 'failed'));
  }
});

export default router;
