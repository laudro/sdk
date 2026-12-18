---
"@laudrohq/sdk": minor
---

`signFormToken` now signs version 2 of the form token, keyed by the hash of the site secret, so a form opened before a site secret rotation still arrives during the 24-hour overlap. It needs an API that answers `form_expired` (409) for an expired or unknown form token; on that answer, get a fresh token and send the form once more.
