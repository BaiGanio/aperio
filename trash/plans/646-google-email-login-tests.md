# Tests: Google login by email or domain (#646)

Plan: `trash/plans/646-google-email-login/646-google-email-login.md`.

## Coverage map

| Plan step | Test group | Coverage |
|---|---|---|
| Step 1 | U1: list reader | spaces, commas, empty, scopes still right |
| Step 2 | C: config registry | gen:env check, budget 41, tier 0 |
| Step 3 | U2: readLoginConfig | lower case, bad entries, auto `email` scope |
| Step 4 | U3: onAllowList | every rule of the check, alone |
| Step 4, 5 | I: login.test.js with the fake login server | the full sign-in, 302 or 403 |
| Decision 7 | I: no personal data in logs | 403 log line |

## U1: list reader (`tests/unit/auth/loginConfig.test.js`)

- **Scopes still read the same.** Input: `APERIO_OIDC_SCOPES="groups, profile groups"`. Expect
  `"openid groups profile"`. Edge: empty gives `"openid"`.
- **A list splits on spaces and commas.** Input: `APERIO_OIDC_ALLOWED_EMAILS="a@x.com, b@y.com  c@z.com"`. Expect
  three entries. Edge: only spaces and commas gives an empty list.

## C: config registry

- **gen:env is up to date.** `npm run gen:env:check` exits 0.
- **Key budget.** `tests/unit/lib/config-registry-metadata.test.js`: budget 41 passes.
- **Tier 0.** Both keys have `tier: 0`, `type: "list"`, `default: ""`, section `login`.

## U2: readLoginConfig (`tests/unit/auth/loginConfig.test.js`)

- **Lower case.** `Ana@Team.COM` loads as `ana@team.com`; `Team.COM` as `team.com`.
- **Empty lists by default.** No keys set: `emails` and `domains` are empty, scopes are `"openid"`.
- **Auto `email` scope.** Emails set, scopes empty: `"openid email"`. Domains set: `"openid email"`.
  Scopes `"email groups"` with a list: `"openid email groups"` (no double `email`).
- **Bad email entries stop the start** (ConfigError, message names the key):
  `*@team.com`, `team.com`, `@team.com`, `a@`, `a@@b.com`, `a b@c.com`.
- **Bad domain entries stop the start:** `@team.com`, `*.team.com`, `ana@team.com`, `team .com`.
- **No secret in the error.** A bad entry error does not have the client secret in it.

## U3: onAllowList (`tests/unit/auth/allowList.test.js`)

Setup: `emails = ["ana@team.com"]`, `domains = ["team.com"]` unless said.

| Name | ID token claims | Expected |
|---|---|---|
| checked email on the list | `email: "ana@team.com", email_verified: true` | true |
| email in other case | `email: "Ana@Team.com", email_verified: true` | true |
| email not checked | `email_verified: false` | false |
| no email_verified (Entra ID shape) | `email: "ana@team.com"` | false |
| email_verified as text | `email_verified: "true"` | false |
| email not on the list | `email: "eve@team.com", email_verified: true`, domains empty | false |
| hd on the list | `hd: "team.com"` | true |
| email ends in the domain, no hd | `email: "eve@team.com", email_verified: true`, emails empty | false |
| hd not on the list | `hd: "evil.com"` | false |
| hd not a string | `hd: ["team.com"]` | false |
| email not a string | `email: ["ana@team.com"], email_verified: true` | false |
| both lists empty | any claims | false |
| no claims | `{}`, `null` | false |

## I: full sign-in (`tests/integration/server/login.test.js`)

Setup: the fake login server, `{ access: null }` (Google access tokens are not JWTs for Aperio).

- **Google, email on the list.** `APERIO_OIDC_ALLOWED_EMAILS=ana@gmail.com`. ID token `email`, `email_verified: true`,
  sent only for the `email` scope (`scoped: { email: {...} }`). Expect 302 and a session cookie.
  This proves Aperio asks for `email` by itself.
- **Google Workspace, domain on the list.** `APERIO_OIDC_ALLOWED_DOMAINS=team.com`, ID token `hd: "team.com"`.
  Expect 302.
- **403 for an email not on the list.** Expect 403 and no session cookie.
- **403 for an email that is not checked.** `email_verified: false`. Expect 403.
- **403 when the email is only in the access token.** Access token made for Aperio with `email` and
  `email_verified`, ID token without. Expect 403.
- **403 with no lists and no role (fail closed).** Google-shaped ID token, no lists set. Expect 403.
- **The role still works with lists set.** Lists set, default Keycloak access token with the role. Expect 302.
- **Keycloak default unchanged.** No lists: the auth URL scope is `openid`; all older tests pass.
- **No personal data in logs.** On a 403 for `eve@team.com`, the captured log has neither `eve@team.com`
  nor `team.com`.

## Test execution order

1. U1, then U2 (U2 uses the list reader).
2. U3 (alone, no config).
3. C (after the keys are in `lib/config.js`).
4. I (needs U2 and U3 green).
5. Then `npm run test:unit`, `node --test tests/integration/server/login.test.js`, `npm run dup:check`.

## Required setup

- Fake login server `tests/helpers/fake-oidc.js`, with the `scoped` option from the scopes change.
- No network, no real Google account. A live Google test is part of the EPIC's live tests, later.

## Red first

Before step 3 and 4: write U2, U3 and I. Run them. They must fail (no `emails`, no `onAllowList`, 403 for
the Google cases). Then build until green.
