# ADR-0050: Pages of others are shown only from the sites that the installation names

- **Status**: Accepted
- **Date**: 2026-12-29
- **Change**: [`060-catalog-timer-and-page-properties`](../../openspec/changes/archive/2026-12-29-060-catalog-timer-and-page-properties/design.md)
  (design D5)

## Context

A property of an entity can be a page of another site, such as a dashboard, and people want to see it
in the entity. It is code of others inside of Tayzu. Until now the policy of
[ADR-0026](0026-strict-content-security-policy.md) allowed no frame at all.

A page inside of Tayzu can look as the sign-in of Tayzu, and the address of a value is written by who can
write entities.

## Decision

1. **The installation says which sites**, with `EMBED_HOSTS`: up to 20 exact names. With none, which is the
   start, every header is as before.
2. **The browser and the app check it.** `frame-src` has those names. The app shows a frame only for an
   `https` address with exactly one of those names, no port and no user name.
3. **The frame can do little**: `sandbox` with scripts, forms, its own origin and new windows. It cannot
   move the page of Tayzu, has no camera, microphone or position, and gets no `Referer`.
4. **`Cross-Origin-Embedder-Policy` is left out when there are sites.** With it, the browser refuses almost
   every page of others. It is for a feature that Tayzu does not use.
5. **The link is always there**, with the name of the site, because a site that refuses to be shown leaves
   an empty frame and the browser tells nobody.

## Alternatives considered

- **A list for each organization.** Rejected: the header goes with the page before anybody signs in, so it
  would have to allow every site, and only the app would protect from a bad address.
- **Any site.** Rejected: a false sign-in inside of Tayzu.
- **A token of the person in the address**, as `specAuthentication` of Port. Rejected: it stays in the
  history of the browser and in the records of others.

## Consequences

- A site is for every organization of the installation. One where anybody can publish must not be named.
- To add a site is a change of the settings and a restart.
- Tayzu cannot say that a page is empty because its site refused.
- `allow-same-origin` lets the page use its own cookies. It is never the origin of Tayzu, which the
  settings refuse, so it cannot take the sandbox out.
