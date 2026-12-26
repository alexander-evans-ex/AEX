# Legacy passport code — archive note (sandbox)

Observed in AEXDBSEND (2026-12-23): `Code.gs` contains legacy passport helpers (e.g. `setupPassportHeaders`, legacy `handlePassport` routing for `tab=PassportRegistrations` / `type=passport`) plus `doGet` shows/projects and `doPost` shows/projects/passport routing. `Passport.gs` already overrides legacy `handlePassport` (its header says so). `PassportV2.gs` (repo copy: `docs/backend/PassportV2.gs`) now overrides `handlePassport` again; `doGet` is not overridden.

Decision this pass: legacy functions were NOT deleted from Code.gs. Deleting them in the live editor without a full copy/paste archive + shows/projects regression in the same deployment was judged not safely verifiable in-browser, and the assignment allows removal only if routing is safely unaffected. They are dead code for passport routing (overridden) but remain as the in-project archive. Next reviewed pass: export Code.gs verbatim into this folder, delete legacy passport functions only, redeploy same deployment, verify shows/projects GET + passport POST.

No records deleted. Existing TEST rows in production tab kept; disposition needs Eddy approval.
