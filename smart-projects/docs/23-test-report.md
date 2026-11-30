# SMART PROJECTS — قائمة الاختبارات ونتائجها

- مولَّد آلياً بـ `node scripts/test-inventory.mjs` من سجل التشغيل الكامل (`npm test`).
- التاريخ: 2026-11-30

## النتائج
| المجموعة | الاختبارات | نجح | فشل |
|---|---|---|---|
| محرك القياس والتسعير وZATCA | 37 | 37 | 0 |
| قاعدة البيانات | 91 | 91 | 0 |
| واجهة API (وحدات + HTTP) | 183 | 183 | 0 |
| المتصفح (Chromium) | 96 | 96 | 0 |
| **المجموع** | **407** | **407** | **0** |

### فحوص قاعدة البيانات الإضافية (test-db.sh)
- ✓ 016 rollback and re-apply succeeded
- ✓ 015 rollback and re-apply succeeded
- ✓ 014 rollback and re-apply succeeded
- ✓ 013 rollback and re-apply succeeded
- ✓ 012 rollback and re-apply succeeded
- ✓ 011 rollback and re-apply succeeded
- ✓ 010 rollback and re-apply succeeded
- ✓ 009 rollback and re-apply succeeded
- ✓ rollback and re-apply succeeded
- ✓ migration tracking (apply once, checksum guard, --rollback)
- ✓ restored: 2 organisations, 16 migrations
- ✓ backup and restore: 83 tables identical, row-level security intact, damaged archive and non-empty target refused

### اختبار الأداء (`npm run test:perf`)
```
┌─────────┬─────────────────────────────────────┬──────┬──────┬────────┬──────┐
│ (index) │ label                               │ p50  │ p95  │ budget │ ok   │
├─────────┼─────────────────────────────────────┼──────┼──────┼────────┼──────┤
│ 0       │ 'Dashboard'                         │ 36   │ 51   │ 400    │ true │
│ 1       │ 'Projects list (2 000)'             │ 59   │ 78   │ 600    │ true │
│ 2       │ 'Projects search'                   │ 31   │ 43   │ 400    │ true │
│ 3       │ 'Project detail'                    │ 17   │ 26   │ 250    │ true │
│ 4       │ 'Project tasks (kanban)'            │ 7    │ 9    │ 250    │ true │
│ 5       │ 'Project measurements'              │ 12   │ 18   │ 300    │ true │
│ 6       │ 'Contacts search (5 000)'           │ 21   │ 30   │ 300    │ true │
│ 7       │ 'Catalogue (1 000 items)'           │ 29   │ 46   │ 500    │ true │
│ 8       │ 'Quotation editor'                  │ 14   │ 20   │ 300    │ true │
│ 9       │ 'My tasks'                          │ 4    │ 7    │ 300    │ true │
│ 10      │ 'Report: projects (2 000 rows)'     │ 89   │ 113  │ 1500   │ true │
│ 11      │ 'Report: quantities (12 000 lines)' │ 52   │ 65   │ 1500   │ true │
│ 12      │ 'Report: quotations'                │ 36   │ 44   │ 1500   │ true │
│ 13      │ 'Excel export: projects'            │ 246  │ 297  │ 3000   │ true │
│ 14      │ 'Advisory council (all advisors)'   │ 1468 │ 1475 │ 8000   │ true │
└─────────┴─────────────────────────────────────┴──────┴──────┴────────┴──────┘
```
"concurrency": { "requests": 200, "errors": 0, "rps": 132, "p50": 121, "p95": 302, "budget": 1500 }

## القائمة الكاملة

### محرك القياس والتسعير وZATCA

**`packages/measure/src/curtain.test.ts`** (10)
- A — wall-mounted pair to the floor (worked example)
- B — recessed single panel to the sill, patterned fabric, blackout lining (worked example)
- C — wide sheer railroaded (turned) when the drop fits the fabric width
- D — drop rules for each mount and length
- missing or contradictory measurements are errors, not guesses
- warnings flag unusual but possible values
- quantity multiplies totals; the order adds waste once on the total
- settings can be overridden per tenant or opening
- roller blinds: recess and wall rules, roll allowance, width limit
- properties hold for 5,000 random curtains

**`packages/measure/src/geometry.test.ts`** (8)
- rectangle: area, perimeter, bounding box
- area does not depend on orientation, position or rotation
- arcs: a circle from two semicircles
- arcs: a rectangular room with a semicircular bay window
- a shallow arc (quarter-circle segment) matches the segment formula
- invalid outlines are rejected
- interior angles reveal right angles and the reflex corner of an L-shaped room
- wall-to-wall carpet picks the direction needing less roll

**`packages/measure/src/pricing.test.ts`** (8)
- decimals are parsed exactly at a fixed scale
- line net rounds half up to the halala
- a curtain quotation worked by hand
- VAT is summed per rate on the discounted base
- margins: missing costs make it unknown; selling below cost is negative
- Arabic numbers in words (commercial usage)
- English numbers in words
- amounts in words with riyals and halalas

**`packages/measure/src/units.test.ts`** (8)
- parses plain numbers in the default unit
- understands Arabic digits, separators and unit names
- parses inches with fractions, and feet-inches
- rejects what cannot be a length
- rounds half up to the millimetre without float artefacts
- formats in each unit
- round trip: every millimetre value survives format → parse in mm and cm
- round trip in inches (1/16") stays within 1 mm

**`packages/measure/src/zatca.test.ts`** (3)
- matches the published ZATCA example byte for byte
- Arabic seller names: lengths are counted in UTF-8 bytes
- refuses incomplete or malformed data instead of printing a wrong code

### قاعدة البيانات

**`db/tests/ai.test.mjs`** (5)
- findings: content is fixed; decided once, by a person, who is recorded
- approval requests: only low-risk actions can be proposed; sensitive ones are refused by the database
- approval requests: decided by a person, rejection needs a reason, the proposal cannot be altered or deleted
- runs are append-only; memory dismissals are unique; everything is isolated per tenant
- sign-in alerts: only this tenant's accounts, only for users.view, and only the flagged ones

**`db/tests/auth-sectors.test.mjs`** (10)
- API role cannot read password hashes or MFA secrets
- session lifecycle: create, resolve, revoke
- cannot open a session in a tenant the user does not belong to
- expired and idle sessions do not resolve
- five failed logins lock the account; success resets the counter
- invite: new account, and an existing account is linked without changing its password
- invite requires users.create
- system roles are read-only; custom roles are editable
- the last tenant admin cannot be removed or deactivated
- curtains & furnishings sector template can be enabled for a tenant

**`db/tests/catalog.test.mjs`** (7)
- default curtain categories are seeded once
- SKU and barcode are unique per tenant (but may repeat across tenants)
- the supplier must be a supplier contact
- every price change is kept in an append-only history
- samples: checkout needs exactly one holder; every status change is logged
- openings can only use the right kind of catalogue item
- tenants never see each other’s catalogue, prices or samples

**`db/tests/execution.test.mjs`** (6)
- work orders: frozen lines, progress after release, status follows the lines
- installation jobs: no double booking, reschedule only while scheduled, checklist before completion
- two people booking the same team at once: only one succeeds
- photos: images only, exact size, kept once the work is closed
- handovers: signing needs a name and a PNG signature; a signed handover is final
- another tenant sees nothing and cannot book with a foreign team

**`db/tests/finance.test.mjs`** (6)
- invoices: totals by VAT rate, number only at issue, then final
- credit notes: only against an issued invoice, never more than what is left
- milestone invoices cannot pass 100 % of the quotation
- receipts: against issued invoices only, never above the balance (also concurrently), voided not deleted
- supplier invoices and payments: no double booking, four eyes, never above the invoice
- another tenant sees nothing

**`db/tests/inventory.test.mjs`** (6)
- purchase order totals, supplier rule, status machine and locking
- receiving: partial then full, through the ledger only; over-receipt refused
- moving average cost, issues at average, returns, transfers, adjustments
- negative stock is impossible, including two concurrent issues
- the ledger is append-only
- another tenant sees and touches nothing

**`db/tests/measurements.test.mjs`** (7)
- the hierarchy cannot mix projects
- curtains need a length type; dimensions are within range (whole-mm input is enforced by the API)
- status machine: submit needs openings; invalid jumps are refused
- submitted and approved measurements are locked at every level
- approval requires a snapshot in the same transaction; reopening starts a new version
- every change to an opening is in the audit log with before and after
- another tenant sees none of it

**`db/tests/performance.test.mjs`** (1)
- visible_projects equals can_project for every scope, and nothing crosses tenants

**`db/tests/portals.test.mjs`** (4)
- maintenance: lifecycle, resolution required, rated once after resolution
- requests for quotation: suppliers only, quotes only while sent, lines frozen once sent
- approvals, acknowledgements and messages are kept as written
- another tenant sees nothing

**`db/tests/projects.test.mjs`** (12)
- new tenants get the general type in the {key, name} stage format
- project codes are sequential per tenant and year, and unique under concurrency
- a new project starts at the first stage of its sector; unknown stages are rejected
- stage and status changes are recorded with note and actor; closing stamps closed_at
- stage history is append-only for the API role
- a stage in use cannot be removed from the project type
- tasks: done forces 100% and completion time; reopening clears it; stage must belong to the sector
- dependencies: no self, no cycles, no cross-project links
- scoped access: project and branch scopes are honoured by can_project / can_branch
- technicians no longer hold tasks.edit (assignee rule replaces it)
- CRM: interactions follow their contact; tenants cannot see each other’s tasks or interactions
- today() follows the business time zone, not the server’s UTC clock

**`db/tests/quotations.test.mjs`** (5)
- totals follow every line change and the header discount (worked example)
- SQL and TypeScript give identical totals on 300 random quotations
- status machine and locking
- versions are history: the API role cannot delete them
- another tenant sees nothing

**`db/tests/reports.test.mjs`** (2)
- export log: append-only, validated, isolated
- print settings: logo up to 300 KB with its type; the audit keeps no image bytes

**`db/tests/security.test.mjs`** (4)
- API keys: resolved only while valid; content fixed; revoked not deleted; plan must include integrations
- plan limits are enforced by the database
- events are written with the business change, and not when it rolls back
- sessions and sign-in history only through their functions

**`db/tests/tenant-isolation.test.mjs`** (12)
- API role is not superuser and cannot bypass RLS
- each tenant sees only its own rows in every tenant table
- no tenant context: reads return nothing and writes are rejected
- cannot insert a row into another tenant
- cannot move a row to another tenant
- audit log is append-only for the API role and for the owner
- role assignment changes are audited with before/after
- permission checks honour scope (tenant / branch / project)
- system role matrix: auditor and portals cannot change data they should not
- API role cannot provision tenants or write the permission catalogue
- login lookup returns only the memberships of that email
- data constraints: dates, budget, project code uniqueness per tenant

### واجهة API (وحدات + HTTP)

**`apps/api/src/common/crypto.test.ts`** (4)
- password hashing: verifies the right password only, salts each hash
- secret encryption round-trips and detects tampering
- temporary passwords satisfy the password policy
- password policy rejects weak passwords

**`apps/api/src/common/csv.test.ts`** (5)
- parses quoted fields with commas, quotes and newlines (RFC 4180)
- strips the BOM and detects semicolon and tab separators
- skips blank lines; maps rows to objects with line numbers
- reports malformed quoting with the line number
- writes CSV with BOM, quoting and formula neutralisation; round-trips

**`apps/api/src/common/custom-fields.test.ts`** (3)
- accepts a valid curtains project
- rejects wrong types, out-of-range numbers and unknown options
- rejects unknown fields and non-object input; enforces required

**`apps/api/src/common/totp.test.ts`** (4)
- base32 matches RFC 4648 test vectors
- HOTP matches RFC 4226 appendix D
- TOTP (SHA-1) matches RFC 6238 appendix B
- verifyTotp accepts ±1 step and rejects others

**`apps/api/src/e2e/ai.e2e.test.ts`** (20)
- registry
- 15 agents with roles, skills, read tools and rules; three proposable actions; the sensitive ones listed as forbidden
- a consultation
- finds the real problems, with evidence, and executes nothing
- consulting again does not duplicate open findings
- agents see only what the requester may see
- no council permission: no access at all
- view-only storekeeper: cannot consult; sees no costs, margins or quotation findings
- a project manager scoped to project B: the council runs within project B only
- human approval workflow
- a proposal is executed only by someone holding the underlying permission
- approved: the task is created in the approver's name; the reorder becomes a DRAFT purchase order
- rejection needs a reason and is recorded
- a client reminder is sent only when a person approves it
- memory, superseding and settings
- a dismissed finding is remembered and not raised again while its facts are unchanged
- a finding that no longer holds is superseded on the next consultation
- notes for a project; settings: disable an agent, change a threshold (admins only)
- failed sign-ins on an account are flagged by the security advisor
- tenant isolation

**`apps/api/src/e2e/api.e2e.test.ts`** (26)
- authentication
- health is public; protected endpoints need a session
- wrong password and unknown e-mail give the same answer
- login sets an httpOnly SameSite cookie and /auth/me describes the session
- state-changing requests without the CSRF header are rejected
- logout revokes the session server-side
- input validation returns field-level issues
- tenant isolation through the API
- a session cannot be pointed at another tenant
- users, roles and permissions
- invite a technician: one-time password, then limited access
- inviting an e-mail that exists in another tenant links it without exposing a password
- system roles are read-only; custom roles work; assigned roles cannot be deleted
- role scope must exist in the same tenant
- the last administrator cannot lock themselves out
- deactivating a member ends their access immediately
- sectors
- enable curtains & furnishings for a tenant
- audit log
- records logins, invites and configuration changes with the actor
- security settings
- MFA: set up, enable, then login requires a valid code
- changing the password revokes the other sessions
- five wrong passwords lock the account even for the right password
- OpenAPI document is served
- login endpoint is rate limited (runs last)

**`apps/api/src/e2e/catalog.e2e.test.ts`** (17)
- catalogue
- enabling the curtains sector seeds 8 categories
- items: fabrics need a width, suppliers must be suppliers, SKUs are unique
- cost prices are hidden from roles that neither edit the catalogue nor see finance
- every price change is kept with its author
- CSV import validates every row, is all-or-nothing, and upserts by SKU
- CSV export: Excel-friendly UTF-8 with BOM, costs only for those allowed
- lookup by barcode, SKU (case-insensitive) or sample code
- samples
- register, check out to a client for a project, overdue, return; every move is logged
- lost / found / retired need catalog.edit
- measurements use the catalogue
- a chosen fabric supplies width and repeat; lining type comes from the lining item; totals per item
- wrong kinds and inactive items are refused; items in use cannot be deleted
- the approval snapshot freezes the chosen items
- isolation
- another tenant cannot find or touch the catalogue or samples

**`apps/api/src/e2e/execution.e2e.test.ts`** (14)
- teams
- create teams with members; rights
- work orders
- created from the approved measurements; not twice
- progress needs a released order; release moves the project to tailoring
- materials are issued from stock against the work order
- the order follows its lines
- installation
- booking: no double booking of a team; calendar and my work
- checklist: only after starting; completion needs the required items
- photos: real images only, readable by the team, kept after completion
- handover
- prepared from the measurements, signed on the device, then final
- dashboard and isolation

**`apps/api/src/e2e/finance.e2e.test.ts`** (14)
- customer invoices
- issuing needs the company VAT number and address; milestones come from the accepted quotation
- issue: consecutive number, simplified type for a consumer, ZATCA QR, then final
- milestones cannot pass 100 % of the quotation
- receipts: never above the balance; voiding needs payments.approve
- credit notes: drafted by the accountant, issued only with approval, within what is left
- a client with a VAT number gets a standard tax invoice
- receivables with ageing
- suppliers
- supplier invoice matched to a purchase order; variance needs a reason; four eyes
- supplier payments: requested, approved by another person, then paid
- project profitability: revenue after credit notes, materials issued, direct supplier costs
- isolation
- milestones on an odd amount: the last one takes the remainder, so nothing is over-billed by a halala

**`apps/api/src/e2e/integrations.e2e.test.ts`** (15)
- API keys
- created once, scoped to permissions the creator holds; never users, roles, settings or approvals
- a key reaches only endpoints within its scopes, without CSRF, and acts as its creator (audited as an integration)
- rate limited per key
- revoked keys stop working at once
- webhooks
- URLs on private networks or without HTTPS are refused
- a business change emits an event in the same transaction; the delivery is HMAC-signed
- a failed delivery is retried later; it can also be retried at once
- a rolled-back change emits nothing; other organisations see nothing
- sessions and sign-in history
- my sessions; sign out one of them
- administrators see sign-ins (including failures) and can sign a user out everywhere
- plans
- usage and limits; a smaller plan blocks new users and switches features off

**`apps/api/src/e2e/inventory.e2e.test.ts`** (16)
- warehouses
- create, unique code, rights
- project needs and purchase orders
- needs come from the accepted quotation; services are not materials
- generate draft orders per supplier, honouring minimum order quantities
- draft edits, submission locks, human approval with four eyes, then send
- receiving: partial, over-receipt refused, then full
- stock
- levels: storekeepers see quantities, not costs
- issue to the project at average cost; shortages are refused with what is available
- returns: at most what the project holds
- transfer keeps the cost; counts need a reason and the approve right
- reorder points and the low-stock list
- cost comparison and isolation
- estimated vs actual material cost per item
- another tenant sees nothing

**`apps/api/src/e2e/lifecycle.e2e.test.ts`** (14)
- 0. the organisation is set up: company, invoicing, people, catalogue, warehouse, teams
- 1. inquiry: a client and a project
- 2. site survey: measurements by the surveyor, approved by the project manager
- 3. quotation from the approved measurements; approved internally; accepted by the client in the portal
- 4. deposit: 50 % tax invoice with its QR, paid in full
- 5. purchasing: orders generated from the project needs, approved by another person, received in full
- 6. production: work order released, materials issued from stock, lines completed
- 7. installation: booked, started, checklist, completed; handover signed by the client; warranty begins
- 8. final invoice for the balance, paid; nothing is owed
- 9. the supplier's invoice matched to what was received, paid with four eyes
- 10. after-sales: the client reports a fault in the portal; resolved under warranty; rated
- 11. the books and the stock reconcile
- 12. the advisory council finds nothing critical on a healthy project; events were recorded for integrations
- 13. the project is closed; it stays readable and its history is complete

**`apps/api/src/e2e/measurements.e2e.test.ts`** (13)
- hierarchy and openings
- site → floor → room with an outline; invalid outlines are refused
- a curtain opening uses the project’s default fullness (2.5) and returns its quantities
- impossible measurements are refused and nothing is stored
- roller blinds, room geometry and project totals
- the stateless calculator gives the same answer
- permissions and workflow
- a technician can view but not measure; a surveyor cannot approve
- submit → locked → returned → corrected → approved with a frozen snapshot
- reopening starts version 2 and keeps the version-1 snapshot
- the history of an opening lists every change with its author
- deleting cascades from a room to its openings (admin, draft only)
- another tenant cannot see or touch any of it

**`apps/api/src/e2e/portal.e2e.test.ts`** (16)
- portal access
- only customers and suppliers get portal logins
- portal users reach no staff endpoint, and staff do not use the portal
- customer portal
- each client sees only their own projects
- the client approves the measurements and accepts the quotation
- messages both ways, with unread counts
- shared documents: only files marked for the client, only to that client
- warranty and maintenance
- signing the handover starts the warranty
- a request from the portal, under warranty, with a photo; visit, resolution, one rating
- out of warranty: a draft service invoice
- supplier portal
- requests for quotation: invited suppliers quote privately; the award makes a draft PO
- purchase orders: only the supplier's own, only once sent; acknowledgement
- supplier invoice from the portal: matched, needs approval, never twice

**`apps/api/src/e2e/projects.e2e.test.ts`** (18)
- contacts (CRM)
- create, validate, search, follow up
- projects
- create a curtains project: auto code, first stage, sector fields validated
- stage moves are recorded with a note; unknown stages are rejected
- a branch-scoped manager sees and creates only within their branch
- closing and cancelling need approval rights; closed projects are frozen
- editing keeps unsent fields and validates sector fields
- a contact used by a project cannot be deleted
- tasks
- create tasks, assign, and compute weighted project progress
- assignees without tasks.edit may update only status and progress of their own tasks
- Kanban move changes column and order
- dependencies: finish-to-start chain, no cycles, no cross-project links
- deleting needs tasks.delete
- dashboard and isolation
- dashboard shows live project, task and follow-up figures
- another tenant cannot reach any of it

**`apps/api/src/e2e/quotations.e2e.test.ts`** (17)
- building from measurements
- refused until measurements are approved
- lines per opening: fabric, lining, track, tailoring, installation, blinds, transport
- cost visibility and rights
- a designer sees prices but no costs or margin, and cannot edit
- lines: validation, catalogue cost recorded, edits recalc totals
- workflow
- submit locks the draft; only an approver approves; then send
- revising a sent quotation supersedes it and copies the lines
- acceptance sets the budget and moves the project to client approval
- rejection needs a reason; an empty draft quotation can be deleted
- expired: a sent quotation past its validity is flagged
- pricing settings
- only settings.edit changes them; values are validated; rules apply to new quotations
- low margin warning
- isolation
- another tenant cannot read or act on a quotation

**`apps/api/src/e2e/reports.e2e.test.ts`** (13)
- reports
- catalogue: 13 reports for the administrator; each other role sees only those its data permissions allow
- every report runs, with and without a period and a project, and exports to Excel
- the figures match the records: invoices, VAT, profitability, customers
- project-scoped users see only their projects; costs are hidden from those who may not see them
- periods are validated
- screen, CSV and Excel carry the same rows; every export is logged
- a printed report is verifiable from its QR: unchanged, then changed when the data moves
- export needs the export permission; the log cannot be altered
- print settings
- paper size and notes; the company logo (PNG/JPEG, up to 300 KB); administrators only
- document center
- contracts archive, versions and change history; scoped to visible projects

### المتصفح (Chromium)

**`e2e/a11y.e2e.test.mjs`** (1 + 1 لكل لغة)
- no critical or serious accessibility violations (${locale})

**`e2e/ai.e2e.test.mjs`** (5)
- consulting the council: an executive summary and findings with their evidence
- the registry: 15 advisors with role, skills, read tools and rules; what they may never do
- approvals: a person without the permission cannot execute; the approver gets a DRAFT purchase order
- the project Advisor tab: dismiss with memory, leave a note, consult on the project
- dashboard card; English (LTR) on a phone

**`e2e/catalog.e2e.test.mjs`** (7)
- add a fabric with width, repeat, colour, cost and margin
- CSV import: validate, see the bad row, fix, import
- a scanned barcode opens the item; CSV export downloads an Excel-ready file
- a technician sees sale prices only
- samples: register, check out to a client, return, history and QR labels
- choosing the catalogue fabric in a measurement fills width and repeat; materials are totalled
- mobile: catalogue and samples fit the phone

**`e2e/execution.e2e.test.mjs`** (8)
- teams: an installation team with the technician, and a workshop
- work order from the approved measurements, released to the workshop
- the tailor records progress on a phone
- cutting sheet prints for the workshop
- book an installation; a double booking is refused clearly; the calendar shows it
- the installer on a phone: start, checklist, photo, finish
- the client signs the handover on the installer's phone
- English calendar

**`e2e/finance.e2e.test.mjs`** (7)
- invoicing settings: address, CR, bank
- a 50 % milestone tax invoice from the accepted quotation, with the ZATCA QR
- record the client payment from the invoice; the receipt voucher prints
- credit note: drafted by the accountant, issued by the executive
- receivables page
- supplier invoice and a payment approved by a second person
- English receivables

**`e2e/inventory.e2e.test.mjs`** (9)
- warehouses: add one from settings
- project needs → draft purchase orders per supplier
- buyer edits and submits; the executive approves; the buyer sends
- storekeeper receives partially, then the rest
- printable purchase order
- issue the project's materials from the project tab (pre-filled with what is in stock)
- cost comparison on the project (people who see costs)
- stock page: value for the admin, quantities only for the storekeeper; count and ledger
- English and mobile

**`e2e/measurements.e2e.test.mjs`** (7)
- the surveyor builds site → floor → room; the room area is calculated
- adding a curtain: Arabic digits, live calculation with the project fullness, diagram, then saved
- a roller blind measured in inches (fractions) is converted to millimetres
- submitting locks the measurements; the surveyor cannot approve
- the manager approves; the printable sheet and a PDF are produced
- reopening starts version 2 and the opening history shows every change
- mobile: the measurements tab and the editor fit the phone

**`e2e/portal.e2e.test.mjs`** (6)
- portal access is granted from the contact page; the temporary password is shown once
- project documents: upload, share with the client, and a new version keeps the old one
- customer portal: own project only, accepts the quotation, sees the document, no staff pages
- customer: a maintenance request with a photo and a message; the staff inbox and maintenance desk
- request for quotation: drafted by staff, priced in the supplier portal, compared and awarded
- the portal in English (LTR) on a phone

**`e2e/projects.e2e.test.mjs`** (10)
- CRM: add a customer and log a call with a follow-up
- create a curtains project for the customer; it starts at "inquiry"
- move the project to "measuring" with a note; history records it
- sector details: options are labelled in Arabic, invalid values are refused, valid ones saved
- Kanban: add tasks, assign one, drag a card to "in progress"
- dependencies and the Gantt timeline run right-to-left in Arabic
- the technician updates only their own tasks
- English: the timeline runs left-to-right
- closing the project freezes stages; the dashboard counts it
- mobile: project page scrolls its board and timeline, not the page

**`e2e/quotations.e2e.test.mjs`** (10)
- build a quotation from the approved measurements
- totals update while typing and are saved on blur
- add a catalogue line (motor) from the search
- a designer sees prices without cost or margin
- submit, approve, send — then the bilingual printable quotation
- client acceptance sets the budget and moves the stage
- revise: a new version from a sent quotation, old one superseded
- quotation list across projects and dashboard counters
- pricing settings change the next quotation
- English and mobile

**`e2e/reports.e2e.test.mjs`** (6)
- the reports page: the table, then CSV and Excel with the very same rows
- print settings: company logo and A5
- the printed report: brand, company logo, export number and verification QR; PDF in A4 landscape and A5
- scanning the QR: unchanged, then changed after a new receipt
- the document center: contracts archive, versions and change history
- English (LTR) on a phone

**`e2e/security.e2e.test.mjs`** (5)
- an API key is shown once, works for an outside system within its scope, and stops working when revoked
- a webhook subscription: secret shown once, signed test delivery
- sessions and sign-in history: a failed attempt is visible; the user's own devices on the account page
- the subscription page: plan, usage against limits, features
- English (LTR) on a phone

**`e2e/web.e2e.test.mjs`** (14)
- Arabic is the default: right-to-left login page
- admin signs in to the Arabic dashboard; sidebar sits on the right
- enable the curtains & furnishings sector
- company: an invalid VAT number is rejected, a valid one is saved
- branch is created under a company
- invite a technician; the temporary password is shown once
- the technician only sees what the role allows
- switching to English flips to left-to-right and is remembered
- roles: system roles are read-only, a custom role can be edited
- audit log records the session’s actions
- two-step verification can be turned on from the UI and is then required
- sidebar collapse is remembered across reloads
- the profile language follows the user to a new device
- mobile (Arabic): no horizontal scrolling and a working drawer menu
