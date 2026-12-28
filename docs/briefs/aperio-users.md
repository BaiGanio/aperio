# Brief: Aperio for more than one person (aperio)

> Status: PLANNED 2026-12-28, not started. Copied from baiganio-platform `plans/aperio-users/brief-aperio.md`. Do not edit it here.
> To change it, open an issue in `BaiGanio/baiganio-platform` (template "Change request").
> Master plan: baiganio-platform `plans/aperio-users/README.md` (private).
> Issue: BaiGanio/baiganio-platform#22. Code plan: BaiGanio/aperio#715.
> This brief has all you need. You do not need the platform repo.

## Goal

Each person who signs in to `https://aperio.live` has their own private memory. Build it as BaiGanio/aperio#715 says.
This brief holds only the facts that other repos share.

## Facts

| Item | Value |
|---|---|
| User key | `iss` + `sub` from the ID token. Never the email. |
| Entry role | `aperio-web` → `aperio-user` (unchanged) |
| Admin role | `aperio-web` → `aperio-admin`, in `resource_access.aperio-web.roles`, next to `aperio-user`. The admin role alone does not open the door. |
| Switch | `APERIO_TEAM_MEMORY`, off by default |
| BGAPI | `APERIO_SERVICE_TOKEN` keeps its 2 routes. It never reaches private items. |
| Privacy notice | `https://baiganio.github.io/legal/aperio` |

## Work

1. Build BaiGanio/aperio#715, steps 1 to 10.
2. On aperio.live, the admin setting is the role `aperio-admin`.
3. Old memories stay hidden from other people until the admin has sorted them.
4. A person who deletes the BaiGanio Account: the admin deletes their Aperio data by hand. No Keycloak events.
5. Link the privacy notice where the person sets the memory passphrase.

## Works when

1. Two people with `aperio-user` never see each other's memories or chats, also with an exact id.
2. A person with `aperio-user` and no `aperio-admin` gets 403 on each admin route.
3. A person with `aperio-admin` and no `aperio-user` gets 403 at the door.
4. The same person with a new email keeps the same memory.
5. The BGAPI token gets no private item.

## Until this is done

Only the owner holds `aperio-user`.

## Out of scope

Open sign-up. Groups. Reading Keycloak delete events.
