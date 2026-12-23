# The organization's appearance

An organization can add its own name and icon to the header of the app, and show
an announcement to all its users. The design is D6 of OpenSpec change
[`047-catalog-ui-customization`](../../openspec/changes/archive/2026-12-23-047-catalog-ui-customization/design.md).
The rest of the app is described in [Catalog UI](catalog-ui.md).

## Who may change it

Every signed-in user of the organization sees the appearance. Only an
administrator can change it, in **User menu > Appearance**
(`/settings/appearance`). For anyone else the menu has no such item, and the page
is the not-found page. The server makes this decision, not the app.

## What can be set

Every part is optional.

| Part            | Limit                                                                                |
| --------------- | ------------------------------------------------------------------------------------ |
| Display name    | 1 to 64 characters, on one line                                                      |
| Icon            | A name from the icon library of the catalog. The app draws a default for another one |
| Announcement    | A text in English and, if you want, one in Spanish, of 1 to 280 characters each      |
| Level           | Information, warning or critical                                                     |
| End time        | A date and a time. The form uses your local time                                     |
| All of it, sent | 8 KiB                                                                                |

A name, an icon and an announcement cannot have characters that hide or turn
text: the bidirectional controls (U+202A to U+202E, U+2066 to U+2069) and the
invisible U+200B, U+2060 and U+FEFF. Each needs at least one visible character.
The joiners U+200C and U+200D are accepted, because emoji and some scripts need
them.

If another administrator saves while you edit, your changes are not saved. The
page tells you so, keeps what you typed, and can load the new version.

## "Tayzu" is always shown

The header shows "Tayzu" first, then the organization's icon and name. They never
replace it. The sign-in page shows neither of them, and no announcement, because
the organization is not known before sign-in.

## The announcement

- It is below the header, on every page of the signed-in app.
- It starts with a fixed label, "Message from your organization", in the user's
  language, and then its level. So it never reads as a message from Tayzu. An
  administrator cannot change or remove the label.
- It is plain text. A web address or HTML in it is shown as the same characters,
  never as a link or as formatting.
- A Spanish user sees the English text when there is no Spanish one.
- An information or a warning can be dismissed. It stays hidden after a reload,
  and comes back after the next sign-in, or when an administrator saves the
  appearance again. A critical announcement cannot be dismissed.
- After its end time it is not shown. If the page is open at that moment, it goes
  away by itself.
- A page that is already open shows a new announcement after a reload.

The browser keeps the version of the dismissed announcement in `sessionStorage`
(`tayzu.dismissedAnnouncement`), and never its text.
