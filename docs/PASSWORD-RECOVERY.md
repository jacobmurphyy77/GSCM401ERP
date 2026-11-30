# Password recovery on GitHub Pages

Customers and employees can use **Forgot password?** from either sign-in screen,
or open `/GSCM401ERP/reset-password/` directly. No existing session or old password
is required. The page requests a Supabase recovery email with that exact redirect.

In Supabase Authentication → URL Configuration, keep the Site URL pointing to the
shop and include `https://jacobmurphyy77.github.io/GSCM401ERP/reset-password/` in
Redirect URLs. The default recovery email template is sufficient. Request recovery
from the app; dashboard-generated emails use the default Site URL instead.

The dedicated static page accepts only a recovery callback, clears its fragment
immediately, and validates its tokens with Supabase before showing the password
form. Its separate Supabase JS client uses a temporary in-memory session and does
not read or replace the normal account cookies. The normal PKCE client is
unchanged. No server, service-role key, custom SMTP, or database migration is
required for this change. Supabase's existing email delivery limits still apply.

The user saves the password with `auth.updateUser`, then follows either sign-in
link. Refreshing the reset page clears the in-memory recovery session; request a
new email if needed. Invalid/used/expired links and email/update failures show
errors and let the user request another email. Only the newest email should be
used. The form applies the existing employee password rules to both account types.

`tests/ui/password-reset.spec.ts` intercepts all Auth requests and covers signed-out
requests, callback validation, token cleanup, mobile layout, password validation,
save success, expired links, and API errors. It never changes a live password.
