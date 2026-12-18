# 05 — Security and data handling

## Principles

1. **Local-first.** Scans, photos and records stay in the device's IndexedDB (web) or the app's
   protected container (iOS). Nothing is uploaded by default; there is no telemetry.
2. **No silent external transmission.** The only outbound path for project data is the optional AI
   relay, and only when: an admin enables it for that project (audited), the user presses the
   external-send button, and the user has seen the exact JSON packet. Each send is audited with its size.
3. **Minimisation.** The context packet is a summary (metrics, fitted values, statuses), not scan
   geometry. Free text (observations, criteria basis), coordinates and geometry are never included; redaction (default on) additionally replaces asset tags/names and scan names with placeholders.
4. **Credentials never in the browser.** The relay holds the API credential, binds to 127.0.0.1 by
   default, enforces an origin allow-list, a body-size limit and a packet schema check.

## Controls

| Control | Implementation | Limits |
|---|---|---|
| Roles: technician < engineer < reviewer < admin | `core/security.js` permission sets; checked in `Repo.write` for every change | Runs in the client: anyone with device access and dev tools can bypass it. It prevents mistakes, not attacks. A server is required for enforcement (see sync design). |
| Separation of duties | Submitter cannot approve/reject own inspection; rejection needs a comment | Same client-side limit |
| Audit trail | Every change writes `{seq, at, actor, role, action, entity, details, prev, hash}` in the same transaction; SHA-256 over canonical JSON chained by `prev` | Tamper-*evident*: editing or deleting an entry breaks verification. Someone with full device access can rewrite the whole chain. Anchoring chain heads to a server would close this. |
| Backup encryption | PBKDF2-HMAC-SHA256, 310 000 iterations, random 16-byte salt → AES-256-GCM, random 12-byte IV, header `RTENC1` | Passphrase strength is the user's responsibility (minimum 10 characters enforced). |
| Restore integrity | Every blob's SHA-256 checked against the manifest; audit chain verified and result reported | |
| iOS storage | `FileProtectionType.complete`, excluded from iCloud backup | Exported files leave this protection |
| Content Security Policy | `script-src 'self'` + importmap hash; no CDN; `connect-src` limited to self, localhost and https (for a user-configured relay) | |
| Service worker | Never intercepts cross-origin requests (relay/API calls) | |

## Threats not addressed (yet)

* Lost/stolen unlocked device → data readable (IndexedDB is not encrypted at rest by the app;
  relies on OS device encryption). Planned: optional workspace passphrase with WebCrypto-encrypted blobs.
* Malicious imported files → parsers are bounds-checked and run in a worker; no fuzzing campaign yet.
* Multi-user integrity → requires the server component.
