-- One-time sign-in codes are bound to the browser that started the SSO flow
-- (sha256 of its flow cookie). Codes without a binding can't be redeemed.
ALTER TABLE auth_codes ADD COLUMN IF NOT EXISTS browser_binding TEXT;
