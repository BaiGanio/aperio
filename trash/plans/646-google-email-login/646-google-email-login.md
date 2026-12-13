# Plan: Google login by email or domain (#646)

> Status: DRAFT 2026-12-13. Waits for approval. Tests: `trash/plans/646-google-email-login-tests.md`.
> EPIC: #646, item "Google: let in people by email or by hosted domain".

## Objective

Let a team sign in with Google, which sends no roles. Aperio lets a person in when the ID token has a
checked email on an allow-list, or a Google Workspace domain (`hd`) on an allow-list. No list = no one gets in
this way.

## Decisions

1. **Two new settings, both tier 0, type list, default empty:**
   - `APERIO_OIDC_ALLOWED_EMAILS`: exact emails, for example `ana@team.com,bo@gmail.com`.
   - `APERIO_OIDC_ALLOWED_DOMAINS`: Google Workspace domains, for example `team.com`. Aperio compares
     these with the `hd` claim only, never with the end of the email.
2. **OR with the role check.** A person gets in with the role (as today) OR with a list match. With both lists
   empty, nothing changes. So the Keycloak default and aperio.live do not change.
3. **Trust only the ID token.** Aperio reads `email`, `email_verified` and `hd` from the ID token only. Not from the
   access token, not from userinfo.
4. **An email counts only when `email_verified` is the boolean `true`.** A missing value, `false` or the text
   `"true"` does not count. Entra ID sends no `email_verified`, so an email list never works there. This is
   right: an Entra ID email can be changed by the user ("nOAuth"). Entra ID uses roles.
5. **Aperio adds the `email` scope itself** when one of the lists is set. Google sends `email` and `hd`
   only for that scope. (Other choice: stop at start when `email` is not in `APERIO_OIDC_SCOPES`. Auto-add is
   simpler for the user and still fails closed.)
6. **Strict at start.** An entry that is not a plain email (`*`, no `@`, spaces) or not a plain domain
   (`@`, `*`) stops Aperio with a ConfigError. Compare without upper and lower case.
7. **No personal data in logs.** A 403 logs no email and no domain.

## Diagram

```mermaid
graph TD
    CB[/auth/callback/] --> T[authorizationCodeGrant: ID token checked]
    T --> R{role in ID or access token?}
    R -->|yes| OK[session cookie]
    R -->|no| E{email_verified === true<br/>and email in ALLOWED_EMAILS?}
    E -->|yes| OK
    E -->|no| D{hd in ALLOWED_DOMAINS?}
    D -->|yes| OK
    D -->|no| NO[403]
    CFG[loginConfig.js<br/>readList + validate] --> R
    CFG --> E
    CFG --> D
    CFG --> S[startLogin scope:<br/>openid + APERIO_OIDC_SCOPES<br/>+ email when a list is set]
```

## Model recommendation

- **Model:** Claude (Sonnet or Opus class), in Claude Code.
- **Why:** this code decides who gets in. Exact rules matter more than cost. Local models are not right for
  security code.
- **Size:** about 150k input tokens, 15k output tokens. Small at Sonnet-class prices (about $3 / $15 per
  million tokens), or no extra cost on a subscription.

## Steps

Each step lists its tests in `trash/plans/646-google-email-login-tests.md`.

1. **One list reader.** In `lib/auth/loginConfig.js`, move the split in `readScopes` into one
   `readList(key)` (spaces or commas). `readScopes` and the two new lists use it. No second copy.
   *Works when:* the scope tests from the last change still pass. (Tests: group U1.)
2. **Config keys** (`lib/config.js`, no-touch zone, needs your approval): add the two keys in section
   "login", after `APERIO_OIDC_SCOPES`. Run `npm run gen:env` and `npm run gen:env:check`. Raise the key
   budget in `tests/unit/lib/config-registry-metadata.test.js` from 39 to 41.
   *Works when:* both commands pass and the budget test passes. (Tests: group C.)
3. **Read and check the lists** in `readLoginConfig`: lower case, check each entry, stop on a bad one. Add
   `email` to the scopes when a list is set.
   *Works when:* good lists load, bad entries stop the start, the scope has `email` only when a list is set.
   (Tests: group U2.)
4. **The allow-list check.** New small file `lib/auth/allowList.js` with
   `onAllowList(idClaims, { emails, domains })`. In `finishLogin` (`lib/auth/oidcClient.js`):
   `allowed = role check || onAllowList(tokens.claims(), settings)`.
   *Works when:* all cases in groups U3 and I pass, and every older login test still passes.
5. **Fake login server.** Add nothing new if possible: `approve(url, { access: null, id: {...} })` already
   sends any ID token claims. Use `scoped: { email: {...} }` (from the scopes change) to prove the `email` scope
   is asked for. (Tests: group I.)
6. **Docs and the EPIC** (after the code is green, ask before writing): see "Doc updates".

## Risks

| Risk | What we do |
|---|---|
| A person types any email at a login server that does not check it, and gets in. | Count an email only with `email_verified === true` in the ID token. |
| Entra ID email can be changed by the user (nOAuth). | Entra sends no `email_verified`, so the email list never matches there. Say in SECURITY.md: use roles for Entra ID. |
| Domain check by email ending lets in every `@gmail.com` user. | Check the `hd` claim only. Personal Gmail accounts have no `hd`. |
| A typo like `*@team.com` lets in more people than wanted. | No wildcards. A bad entry stops Aperio at start. |
| The lists open a Keycloak setup by mistake. | Both lists are empty by default. Only someone who sets them opens this path. aperio.live sets none. |
| `hd` is not sent for the `email` scope alone. | Check against Google's docs during step 3. If it needs `profile`, add that to the auto scope and to the test. |
| A removed email stays signed in. | Today a restart ends all sessions, and a list change needs a restart. Say so in the help text. |
| Emails end up in logs. | No email or domain in any log line. A test checks the 403 log. |

## Contract

`docs/briefs/accounts.md` does not change. The Keycloak role path and its defaults stay the same.

## Doc updates

- `CHANGELOG.md` (Unreleased, Added).
- `FEATURES.md:324`: add the two settings to the login line.
- `SECURITY.md:85`: email counts only when checked; Entra ID uses roles; lists are an OR with the role.
- `id/reference/aperio-live.md`: step 3 of "Login" names the lists.
- `.env.example` and `docs/config-reference.md`: by `npm run gen:env`.
- #646: tick the Google box. Google moves from "does not work" to "should work, live test open" in the table.
- Landing page: no change now. It waits for the live tests.
