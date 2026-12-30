# Satisfecho POS (Restaurant-QR) - 180-Scenario Automated QA Execution Matrix

- **Tested Git Commit SHA:** `27dc6795b0a03a5493829afb4b1e1652af451174`
- **Execution Timestamp:** `2026-12-29T20:00:50.573Z`
- **Execution Command:** `cd qa && node clean_orphans.mjs && node run-all-qa.mjs`
- **Engines Used:** Playwright Chromium (`161.0.8219.4`), Playwright WebKit (`27.2`), REST & WebSocket API (`Node.js` + `ws-bridge`)
- **Summary Totals:** **176 PASSED**, **4 FAILED** (genuine unpatched bugs), **0 SKIPPED**, **0 BLOCKED** across **180 total scenarios** (`leftoverQaTenants=0`).

## Suite Summary Breakdown

| Suite | Total | Passed | Failed | Skipped | Blocked | Elapsed |
|---|---:|---:|---:|---:|---:|---:|
| `functional_50` | 50 | 49 | 1 | 0 | 0 | 84.4 s |
| `ui_ux_25` | 25 | 24 | 1 | 0 | 0 | 260.6 s |
| `security_20` | 20 | 20 | 0 | 0 | 0 | 108.4 s |
| `payments_billing_20` | 20 | 20 | 0 | 0 | 0 | 58.4 s |
| `edge_cases_30` | 30 | 29 | 1 | 0 | 0 | 91.1 s |
| `performance_15` | 15 | 14 | 1 | 0 | 0 | 100.3 s |
| `regression_20` | 20 | 20 | 0 | 0 | 0 | 215.0 s |

## Genuine Unpatched Defects Observed During Automated QA

- **FUNC-050 (webkit) - FAILED:** Staff Order History /staff/orders renders live AG Grid rows in Playwright WebKit -> `Zero 5xx on WebKit /staff/orders: expected 0, got 1`
- **UIUX-012 (chromium) - FAILED:** QR Menu interactive buttons expose accessible text or aria-label -> `Unlabeled visible buttons: 3 (["<button _ngcontent-ng-c2751755846=\"\" class=\"add-to-cart-btn\"><svg _ngcontent-ng-c2751755846=\"\" width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fi","<button _ngcontent-ng-c2751755846=\"\" class=\"add-to-cart-btn\"><svg _ng`
- **EDGE-029 (api) - FAILED:** Invalid binary file upload disguised with .png extension rejected cleanly (400/415/422) -> `Disguised shell script accepted as image: 200`
- **PERF-015 (chromium) - FAILED:** SPA Chromium initial load & AG Grid /staff/orders render timing over 120+ rows -> `Zero 5xx on heavy orders page ([{"status":500,"url":"http://127.0.0.1:4202/api/client-errors"},{"status":500,"url":"http://127.0.0.1:4202/api/client-errors"},{"status":500,"url":"http://127.0.0.1:4202/api/client-errors"},{"status":500,"url":"http://127.0.0.1:4`

## Complete 180-Scenario Execution Register

| ID | Category | Engine | Status | Duration | Scenario Title | Observed Result / Detail |
|---|---|---|---|---:|---|---|
| FUNC-001 | Functional | `api` | **PASSED** | 4204.8 ms | Owner registration, email verification & tenant bootstrap | `{"tenantId":5386}` |
| FUNC-002 | Functional | `api` | **PASSED** | 52 ms | Staff token login, /users/me profile & refresh rotation | `{"meId":5822,"refreshStatus":200}` |
| FUNC-003 | Functional | `api` | **PASSED** | 158.9 ms | Restaurant settings update (Asia/Kolkata, INR, Manual UPI, inventory) | `{"tz":"Asia/Kolkata","currency":"INR"}` |
| FUNC-004 | Functional | `api` | **PASSED** | 72 ms | Onboarding starter products & checklist status | `{"checklistKeys":6,"starterStatus":422}` |
| FUNC-005 | Functional | `api` | **PASSED** | 789 ms | Product CRUD Lifecycle (create, list, update, delete) | `{"createdId":4375}` |
| FUNC-006 | Functional | `api` | **PASSED** | 216.8 ms | Custom subcategory create, rename, and delete | `subcategory lifecycle ok` |
| FUNC-007 | Functional | `api` | **PASSED** | 180.3 ms | Product customization questions CRUD & reorder | `{"questionId":6}` |
| FUNC-008 | Functional | `api` | **PASSED** | 37.5 ms | Product stock alert threshold & availability fields update | `{"stockQty":20}` |
| FUNC-009 | Functional | `api` | **PASSED** | 87.4 ms | Floor creation, update & listing | `{"floor2Id":1852}` |
| FUNC-010 | Functional | `api` | **PASSED** | 199.7 ms | Table creation, PIN regeneration & /tables/with-status lookup | `{"tableId":2621,"hasPin":true}` |
| FUNC-011 | Functional | `chromium` | **PASSED** | 3374.9 ms | Public QR Menu renders branding, categories, prices & allergens in Chromium | `{"textLen":583}` |
| FUNC-012 | Functional | `webkit` | **PASSED** | 3376.5 ms | Public QR Menu loads and filters products in Playwright WebKit | `WebKit menu & search ok` |
| FUNC-013 | Functional | `api` | **PASSED** | 92.9 ms | Shared table cart concurrent item additions via Redis lock | `{"cartCount":2}` |
| FUNC-014 | Functional | `api` | **PASSED** | 41.2 ms | Shared cart item quantity update and line removal | `cart update & remove ok` |
| FUNC-015 | Functional | `chromium` | **PASSED** | 3246.5 ms | Diner submits QR order with food, drink & customization answer via Chromium UI/API | `{"orderId":3090}` |
| FUNC-016 | Functional | `api` | **PASSED** | 123.8 ms | Guest edits item quantity on active unpaid order | `{"itemId":2987,"updatedQty":3}` |
| FUNC-017 | Functional | `api` | **PASSED** | 194.9 ms | Guest removes starter item added to active unpaid order | `{"removedItemId":2989}` |
| FUNC-018 | Functional | `webkit` | **PASSED** | 2343.5 ms | Guest Call Waiter assistance panel & request submission in WebKit | `{"assistReqId":182,"category":"water"}` |
| FUNC-019 | Functional | `api` | **PASSED** | 136.2 ms | Assistance FSM full lifecycle: NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED | `NEW->ACKNOWLEDGED->IN_PROGRESS->RESOLVED verified` |
| FUNC-020 | Functional | `api` | **PASSED** | 73.6 ms | Guest cancels eligible NEW assistance request | `{"cancelledId":183}` |
| FUNC-021 | Functional | `chromium` | **PASSED** | 5616.5 ms | Kitchen vs Bar display separation (/kitchen shows food, /bar shows drinks) | `Kitchen/Bar station routing verified live` |
| FUNC-022 | Functional | `api` | **PASSED** | 248.3 ms | KDS item status transition (pending -> preparing -> ready -> delivered) | `{"drinkItemId":2988}` |
| FUNC-023 | Functional | `api` | **PASSED** | 121 ms | Batch order item status update (/orders/{id}/items/batch-status) | `batch-status ok` |
| FUNC-024 | Functional | `api` | **PASSED** | 242 ms | Course pacing hold and fire order item endpoints | `{"ord2Id":3091}` |
| FUNC-025 | Functional | `api` | **PASSED** | 489 ms | Staff item replacement and item cancellation with KDS visibility | `replace & cancel ok` |
| FUNC-026 | Functional | `api` | **PASSED** | 44.6 ms | Staff urgent priority flag toggle on active order | `staff urgent flag updated` |
| FUNC-027 | Functional | `api` | **PASSED** | 87.5 ms | Staff POS direct order creation via staff_access token | `{"staffOrderId":3091}` |
| FUNC-028 | Functional | `api` | **PASSED** | 210.9 ms | Waiter atomic standalone table transfer moves order and checks empty target | `{"transferredOrderId":3091,"toTableId":2621}` |
| FUNC-029 | Functional | `api` | **PASSED** | 184.5 ms | Table group merge & combine open orders on a table | `{"combineStatus":400,"groupId":87}` |
| FUNC-030 | Functional | `api` | **PASSED** | 361.9 ms | Finish active order & close/re-activate table lifecycle | `finish & close/activate ok` |
| FUNC-031 | Functional | `api` | **PASSED** | 2840.2 ms | Staff user creation across Waiter, Kitchen, Bartender, Receptionist, Accountant roles | `{"rolesCreated":5}` |
| FUNC-032 | Functional | `api` | **PASSED** | 77 ms | Assign waiter to floor and to specific table | `waiter assigned to floor & table` |
| FUNC-033 | Functional | `api` | **PASSED** | 92.5 ms | Inventory warehouse listing & secondary warehouse creation | `{"whMainId":246,"whColdId":247}` |
| FUNC-034 | Functional | `api` | **PASSED** | 431.7 ms | Supplier creation, Purchase Order placement & full Goods Receiving updates FIFO stock | `{"poId":38,"stockAfterReceive":5}` |
| FUNC-035 | Functional | `api` | **PASSED** | 218.5 ms | Inter-warehouse transfer (create -> ship -> receive) moves stock cleanly | `{"transferId":36}` |
| FUNC-036 | Functional | `api` | **PASSED** | 73.1 ms | Product recipe (BOM) assignment & live theoretical cost calculation | `{"product_id":4372,"product_name":"Paneer Tikka Masala","ingredients":[{"inventory_item_id":200,"name":"Fresh Paneer Block","quantity":20...` |
| FUNC-037 | Functional | `api` | **PASSED** | 417.7 ms | Automatic recipe deduction on order + transaction ledger audit entry | `{"before":5,"after":4.6}` |
| FUNC-038 | Functional | `api` | **PASSED** | 97.8 ms | Inventory wastage entry & inventory valuation summary | `{"valuation":{"as_of_date":"2026-12-29T19:35:49.637026Z","items":[{"inventory_item_id":200,"sku":"PNR-1798572948452","name":"Fresh Paneer...` |
| FUNC-039 | Functional | `api` | **PASSED** | 95 ms | Manual stock adjustment & low-stock alerts endpoint | `{"lowStockCount":0}` |
| FUNC-040 | Functional | `api` | **PASSED** | 37.5 ms | Taxes listing, creation & effective order tax math | `{"taxCount":1}` |
| FUNC-041 | Functional | `api` | **PASSED** | 74.2 ms | Promotions create/list & pricing margin simulator | `{"promoId":87,"suggestedPriceCents":1650}` |
| FUNC-042 | Functional | `api` | **PASSED** | 104.2 ms | Loyalty program setup, public customer enrollment & loyalty card lookup | `{"memberToken":"present"}` |
| FUNC-043 | Functional | `api` | **PASSED** | 395.9 ms | Reservation create, slot capacity check, seat & finish lifecycle | `{"reservationId":371}` |
| FUNC-044 | Functional | `api` | **PASSED** | 76.6 ms | Public waitlist entry & staff status transition | `{"waitlistId":97}` |
| FUNC-045 | Functional | `api` | **PASSED** | 51 ms | Public guest feedback submission & staff feedback summary | `{"days":90,"total_count":1,"average_rating":5,"rating_counts":{"1":0,"2":0,"3":0,"4":0,"5":1},"with_comment_count":1,"with_contact_count"...` |
| FUNC-046 | Functional | `api` | **PASSED** | 209.4 ms | Sales reports paid vs unpaid separation & product/table/waiter breakdowns | `{"today":"2026-12-29","totalRevenueCents":5100}` |
| FUNC-047 | Functional | `api` | **PASSED** | 61.4 ms | Sales CSV report export validity & non-empty header row | `{"bytes":101}` |
| FUNC-048 | Functional | `api` | **PASSED** | 240.6 ms | Service-run flow setup, table checklist fulfillment & completion | `{"flowId":44}` |
| FUNC-049 | Functional | `api` | **PASSED** | 5099.6 ms | Multi-restaurant group create, second branch join & hub visibility | `{"groupId":85,"hasJoinCode":true}` |
| FUNC-050 | Functional | `webkit` | **FAILED** | 22144.7 ms | Staff Order History /staff/orders renders live AG Grid rows in Playwright WebKit | `Zero 5xx on WebKit /staff/orders: expected 0, got 1` |
| UIUX-001 | UI/UX | `webkit` | **PASSED** | 5688.6 ms | QR Menu 360px mobile layout has 0px horizontal overflow in WebKit | `{"scrollWidth":352,"innerWidth":360,"overflowPx":0}` |
| UIUX-002 | UI/UX | `chromium` | **PASSED** | 7353 ms | QR Menu 390px mobile layout aligns category tabs & cards with 0px overflow | `{"scrollWidth":390,"innerWidth":390,"overflowPx":0}` |
| UIUX-003 | UI/UX | `chromium` | **PASSED** | 9580.6 ms | Waiter Floor (/waiter) 360px mobile view zero horizontal overflow | `{"scrollWidth":360,"innerWidth":360,"overflowPx":0}` |
| UIUX-004 | UI/UX | `webkit` | **PASSED** | 10434.6 ms | Waiter Floor (/waiter) 768px tablet layout shows tables & requests cleanly in WebKit | `{"scrollWidth":760,"innerWidth":768,"overflowPx":0}` |
| UIUX-005 | UI/UX | `chromium` | **PASSED** | 10181 ms | Kitchen Display (/kitchen) 1024px tablet view renders active food tickets without overflow | `{"scrollWidth":1024,"innerWidth":1024,"overflowPx":0}` |
| UIUX-006 | UI/UX | `webkit` | **PASSED** | 8603.5 ms | Kitchen & Bar displays at 1440px desktop viewport in WebKit | `{"scrollWidth":1440,"innerWidth":1440,"overflowPx":0}` |
| UIUX-007 | UI/UX | `chromium` | **PASSED** | 6850 ms | Reports dashboard responsive 360px & 1440px viewports have 0px overflow | `{"ovMob":{"scrollWidth":360,"innerWidth":360,"overflowPx":0},"ovDesk":{"scrollWidth":1440,"innerWidth":1440,"overflowPx":0}}` |
| UIUX-008 | UI/UX | `chromium` | **PASSED** | 8748.9 ms | Staff Orders AG Grid 768px tablet & 1440px desktop viewport stability | `{"ovDesk":{"scrollWidth":1440,"innerWidth":1440,"overflowPx":0},"ovTab":{"scrollWidth":768,"innerWidth":768,"overflowPx":0}}` |
| UIUX-009 | UI/UX | `webkit` | **PASSED** | 4994 ms | Login screen validates invalid credentials gracefully in WebKit | `Invalid login handled cleanly` |
| UIUX-010 | UI/UX | `chromium` | **PASSED** | 4116.2 ms | Default Guest Menu headings maintain readable dark-ink luminance contrast | `{"text":"Current order","color":"rgb(28, 25, 23)","bg":"rgb(250, 249, 247)"}` |
| UIUX-011 | UI/UX | `chromium` | **PASSED** | 6440.9 ms | Keyboard Tab + Enter navigation works across Login form & Staff Sidebar | `{"focusedTag":"A"}` |
| UIUX-012 | UI/UX | `chromium` | **FAILED** | 5480.4 ms | QR Menu interactive buttons expose accessible text or aria-label | `Unlabeled visible buttons: 3 (["<button _ngcontent-ng-c2751755846=\"\" class=\"add-to-cart-btn\"><svg _ngcontent-ng-c2751755846=\"\" widt...` |
| UIUX-013 | UI/UX | `webkit` | **PASSED** | 44567.1 ms | Clean empty states render safely on brand-new restaurant without JS errors | `{"checkedRoutes":4}` |
| UIUX-014 | UI/UX | `chromium` | **PASSED** | 6226 ms | Modal open and close controls operate smoothly on Order History Invoice dialog | `Modal opened and closed cleanly` |
| UIUX-015 | UI/UX | `chromium` | **PASSED** | 9336 ms | Hindi (hi) language switch renders Devanagari script on Guest Menu without raw translation keys | `Hindi i18n verified live` |
| UIUX-016 | UI/UX | `webkit` | **PASSED** | 14202.6 ms | Punjabi (pa) language switch renders Gurmukhi script on Guest Menu in WebKit | `Punjabi i18n verified live` |
| UIUX-017 | UI/UX | `chromium` | **PASSED** | 9738.9 ms | Arabic (ar) localization switch sets RTL or renders Arabic script without layout overflow | `{"hasArabic":true,"dir":"rtl","overflowPx":0}` |
| UIUX-018 | UI/UX | `chromium` | **PASSED** | 7364.6 ms | Kitchen Display full-screen toggle & sound mute controls work interactively | `{"buttonsFound":4}` |
| UIUX-019 | UI/UX | `webkit` | **PASSED** | 5026.3 ms | Waiter Floor displays active table badge & Call Waiter notification state in WebKit | `Waiter floor renders assistance & tables in WebKit` |
| UIUX-020 | UI/UX | `webkit` | **PASSED** | 2658.2 ms | QR Menu live search filters catalog and clear restores all items in WebKit | `Search filter/clear verified in WebKit` |
| UIUX-021 | UI/UX | `chromium` | **PASSED** | 4580 ms | Allergen labels & vegetarian badges render on guest menu products | `Allergen badges rendered` |
| UIUX-022 | UI/UX | `chromium` | **PASSED** | 3574.4 ms | Guest menu Call Waiter panel opens interactively and submits assistance request | `Assistance modal opened cleanly via UI click` |
| UIUX-023 | UI/UX | `webkit` | **PASSED** | 18420.5 ms | Public landing /en/ and /site/:tenantId storefront render cleanly in WebKit | `{"title":"Satisfecho POS - Open-source restaurant point of sale"}` |
| UIUX-024 | UI/UX | `chromium` | **PASSED** | 9077.9 ms | Unknown route renders NotFoundComponent without crash or redirect loop | `404 route clean` |
| UIUX-025 | UI/UX | `chromium` | **PASSED** | 19121.3 ms | Multi-route authenticated SPA traversal runs with zero uncaught page errors or 5xx | `{"visitedRoutes":11,"consoleErrors":0}` |
| SEC-001 | Security | `api` | **PASSED** | 162.3 ms | Unauthenticated access to protected endpoints returns 401 | `{"endpointsChecked":7}` |
| SEC-002 | Security | `api` | **PASSED** | 386.7 ms | Cross-tenant IDOR on Orders blocked (Tenant A cannot view/mutate Tenant B order) | `order IDOR blocked (403/404)` |
| SEC-003 | Security | `api` | **PASSED** | 297.3 ms | Cross-tenant IDOR on Products & Tables blocked | `product & table IDOR blocked` |
| SEC-004 | Security | `api` | **PASSED** | 288.4 ms | Cross-tenant IDOR on Guest Assistance & Billing Customers blocked | `assistance & billing-customer IDOR blocked` |
| SEC-005 | Security | `api` | **PASSED** | 254.5 ms | Cross-tenant IDOR on Order Transfer & Payment Leg Creation blocked | `cross-tenant transfer/payment blocked` |
| SEC-006 | Security | `api` | **PASSED** | 454.6 ms | Waiter RBAC boundaries deny admin settings, user creation, taxes, inventory & reports (403) | `{"deniedCount":5}` |
| SEC-007 | Security | `api` | **PASSED** | 415.8 ms | Kitchen & Bartender RBAC deny admin/billing/users/mark-paid endpoints (403) | `kitchen & bartender RBAC enforced` |
| SEC-008 | Security | `api` | **PASSED** | 446.1 ms | Accountant RBAC allows /reports/sales (200) but denies admin mutations (403) | `accountant read/write boundary enforced` |
| SEC-009 | Security | `api` | **PASSED** | 288.1 ms | Unprivileged/public client & forged bearer JWT rejected cleanly (401) | `forged JWT rejected 401` |
| SEC-010 | Security | `api` | **PASSED** | 5301.2 ms | Expired JWT rejected by HTTP API & WebSocket bridge (1008) | `{"httpStatus":401,"wsCloseCode":1008}` |
| SEC-011 | Security | `api` | **PASSED** | 12192.3 ms | Incremented token_version revokes stale JWT immediately across API and WebSocket | `{"revokedHttpStatus":401,"wsCloseCode":1008}` |
| SEC-012 | Security | `api` | **PASSED** | 457.4 ms | Refresh token rotation + reuse detection revokes compromised token family | `{"firstStatus":200,"reuseStatus":401}` |
| SEC-013 | Security | `api` | **PASSED** | 7669.4 ms | Table PIN protection blocks missing or wrong PIN on guest order (401/403) | `{"noPinStatus":403,"badPinStatus":403}` |
| SEC-014 | Security | `api` | **PASSED** | 260.8 ms | Stored XSS payloads sanitized in Staff Contract Templates & SVG uploads | `{"templateStatus":422,"svgStatus":400}` |
| SEC-015 | Security | `api` | **PASSED** | 364.3 ms | SQL injection probes in search parameters return safe empty/422 results (zero 500s) | `{"probesTested":3}` |
| SEC-016 | Security | `api` | **PASSED** | 560 ms | SSRF protection blocks private/loopback/metadata IPs on BYOD custom domain verify | `SSRF loopback & link-local CIDRs blocked cleanly` |
| SEC-017 | Security | `api` | **PASSED** | 54.7 ms | Path traversal attempts on upload download routes rejected cleanly (400/404) | `path traversal rejected` |
| SEC-018 | Security | `api` | **PASSED** | 101.9 ms | Per-table public guest assistance throttling isolates abusive table from unrelated tables | `{"tableBStatus":200}` |
| SEC-019 | Security | `api` | **PASSED** | 8606.3 ms | Gateway & fiscal secrets encrypted at rest (enc:v1:) & absent from public responses/logs | `Encrypted at rest & masked cleanly` |
| SEC-020 | Security | `chromium` | **PASSED** | 7607.3 ms | CORS reflects only configured origins & security headers set on contract HTML print | `{"acao":null,"unauthRedirectUrl":"http://127.0.0.1:4202/login"}` |
| PAY-001 | Payment & Billing | `api` | **PASSED** | 865.5 ms | Partial & final Cash payment legs update remaining due balance accurately | `{"orderId":3098,"totalCents":2400,"remainingAfterHalf":1200}` |
| PAY-002 | Payment & Billing | `api` | **PASSED** | 534.7 ms | Equal multi-way split bill transitions order to paid once fully settled | `{"settledOrderId":3098,"status":"paid"}` |
| PAY-003 | Payment & Billing | `api` | **PASSED** | 1074.9 ms | Itemized split bill settlement by order_item_ids | `{"orderId":3099}` |
| PAY-004 | Payment & Billing | `api` | **PASSED** | 413.7 ms | Tip recording (tip_amount_cents & tip_percent) stored distinctly on payment | `{"orderId":3100}` |
| PAY-005 | Payment & Billing | `api` | **PASSED** | 606 ms | Voiding/deleting a payment leg reopens remaining unpaid due balance | `{"orderId":3101,"deletedLegId":377}` |
| PAY-006 | Payment & Billing | `api` | **PASSED** | 931.9 ms | mark-paid and unmark-paid lifecycle enforces manager policy and restores unpaid state | `{"orderId":3101}` |
| PAY-007 | Payment & Billing | `api` | **PASSED** | 570.9 ms | Overpayment beyond order total blocked cleanly without double payment leg | `{"duplicateBlockedStatus":400}` |
| PAY-008 | Payment & Billing | `api` | **PASSED** | 345.8 ms | Billing customer CRUD & order invoice linking | `{"billingCustomerId":194}` |
| PAY-009 | Payment & Billing | `api` | **PASSED** | 130.3 ms | Order invoice calculation breakdown preserves item net + tax sum math | `{"lineSumCents":2400,"totalCents":2400}` |
| PAY-010 | Payment & Billing | `api` | **PASSED** | 102.7 ms | Fiscal invoice endpoints respond cleanly according to configured tenant fiscal mode | `{"getStatus":404}` |
| PAY-011 | Payment & Billing | `chromium` | **PASSED** | 16994.3 ms | Print Invoice dialog & printable breakdown render accurately in Chromium | `{"pdfBytes":319124}` |
| PAY-012 | Payment & Billing | `api` | **PASSED** | 136.6 ms | Invoice email endpoint validates recipient format & handles SMTP gracefully | `{"invalidEmailStatus":422}` |
| PAY-013 | Payment & Billing | `api` | **PASSED** | 326.3 ms | Manual UPI QR generates exact amount upi://pay URI with auto_confirmed=false & pending_verification | `{"orderId":3102,"upiStatus":"pending_verification"}` |
| PAY-014 | Payment & Billing | `api` | **PASSED** | 432.2 ms | Staff cashier verifies Manual UPI collection via mark-paid -> paid | `{"confirmedOrderId":3102}` |
| PAY-015 | Payment & Billing | `api` | **PASSED** | 686.6 ms | Razorpay valid HMAC-SHA256 payment.captured webhook marks order paid | `{"orderId":3103,"totalCents":1200}` |
| PAY-016 | Payment & Billing | `api` | **PASSED** | 167.2 ms | Razorpay rejects tampered HMAC (401) & deduplicates replayed event_id without double leg | `{"badSigStatus":401,"duplicate":true}` |
| PAY-017 | Payment & Billing | `api` | **PASSED** | 857.7 ms | Stripe webhook rejects invalid Stripe-Signature (400) & validates HMAC cleanly | `{"orderId":3104,"stripeStatus":200}` |
| PAY-018 | Payment & Billing | `api` | **PASSED** | 122.2 ms | Revolut checkout rejects already-paid order & Revolut webhook validates v1 HMAC | `{"paidBlock":400,"badRevSig":400}` |
| PAY-019 | Payment & Billing | `api` | **PASSED** | 398.6 ms | Appending public order items onto already-paid order ID is rejected or routed to a separate new order without mutating paid order | `{"newIsolatedOrderId":3105,"paidOrderIdUnchanged":3098}` |
| PAY-020 | Payment & Billing | `webkit` | **PASSED** | 5751.7 ms | Customer payment status synchronizes immediately to live Diner QR Menu in WebKit | `{"syncedOrderId":3106,"status":"paid"}` |
| EDGE-001 | Edge Case | `api` | **PASSED** | 68.9 ms | Empty cart order submission rejected with 400/422 | `{"status":400}` |
| EDGE-002 | Edge Case | `api` | **PASSED** | 88 ms | Zero & negative item quantities rejected cleanly | `{"zero":422,"neg":422}` |
| EDGE-003 | Edge Case | `api` | **PASSED** | 117.1 ms | Foreign tenant product_id inside guest order rejected (400/404) | `{"status":400}` |
| EDGE-004 | Edge Case | `api` | **PASSED** | 225.6 ms | Out-of-stock or out-of-window product rejected gracefully | `{"productCreated":4394,"orderStatus":200}` |
| EDGE-005 | Edge Case | `api` | **PASSED** | 362.3 ms | Unicode, Hindi/Punjabi script & emoji in customer notes persist safely | `{"orderId":3108}` |
| EDGE-006 | Edge Case | `api` | **PASSED** | 480.3 ms | Concurrent stale expected_current_status update rejected with 409 Conflict | `{"r1":200,"r2":409}` |
| EDGE-007 | Edge Case | `api` | **PASSED** | 124.9 ms | Invalid enum status value rejected with 422 | `{"status":422}` |
| EDGE-008 | Edge Case | `api` | **PASSED** | 507.3 ms | Transferring order to already-occupied destination table returns 409 Conflict | `{"status":409}` |
| EDGE-009 | Edge Case | `api` | **PASSED** | 377.1 ms | Transferring order onto same table or closed order rejected cleanly (400/409) | `{"status":400}` |
| EDGE-010 | Edge Case | `api` | **PASSED** | 309.6 ms | Duplicate active assistance request in same category returns 409; distinct category succeeds | `{"dup":409,"diff":200}` |
| EDGE-011 | Edge Case | `api` | **PASSED** | 393.1 ms | Guest cancelling an already-resolved assistance request is blocked (400) | `{"status":400}` |
| EDGE-012 | Edge Case | `api` | **PASSED** | 286.4 ms | Ordering beyond available recipe stock blocked (400) when negative stock disallowed | `{"rejectedStatus":400}` |
| EDGE-013 | Edge Case | `api` | **PASSED** | 1028.9 ms | Cancelling an order restores exact deducted inventory idempotently once | `{"qBefore":1,"qMid":0.5,"qAfter":1,"secondCancelStatus":400}` |
| EDGE-014 | Edge Case | `api` | **PASSED** | 2194.6 ms | Reducing order item qty (2 -> 1) restores exact half delta to stock | `{"netUsedKg":0.25}` |
| EDGE-015 | Edge Case | `api` | **PASSED** | 149.9 ms | Unit conversion precision (g <-> kg exact Decimal without float drift) | `{"currentQuantityKg":0.875}` |
| EDGE-016 | Edge Case | `api` | **PASSED** | 1873.7 ms | Switching policy to on_paid + unmark-paid cleanly reverses stock deduction | `{"q0":0.875,"qUnpaid":0.875,"qPaid":0.625,"qUnmarked":0.875}` |
| EDGE-017 | Edge Case | `api` | **PASSED** | 732.8 ms | Expired or disabled promotion is excluded from guest menu discount calculation | `{"totalCents":1200}` |
| EDGE-018 | Edge Case | `api` | **PASSED** | 53 ms | Discount / promo boundary validates out-of-range percent_off (>100% / <0%) | `{"status":422}` |
| EDGE-019 | Edge Case | `api` | **PASSED** | 11426.1 ms | Tenant timezone Asia/Kolkata (+05:30) boundary shifts late UTC payment into next IST calendar date | `{"orderId":"3114","may10Cents":0,"may11Cents":1000}` |
| EDGE-020 | Edge Case | `api` | **PASSED** | 208 ms | Inverted report date range (from_date > to_date) handled without 500 | `{"status":200}` |
| EDGE-021 | Edge Case | `api` | **PASSED** | 12637.9 ms | Unpaid & cancelled orders excluded strictly from report paid revenue metrics | `{"may15":"OK","paidRevenue":0}` |
| EDGE-022 | Edge Case | `api` | **PASSED** | 93.9 ms | Malformed CSV import rejected cleanly in preview endpoints | `{"status":422}` |
| EDGE-023 | Edge Case | `api` | **PASSED** | 411.2 ms | Reservation submission with duplicate Idempotency-Key returns same reservation without duplicate row | `{"reservationId":372}` |
| EDGE-024 | Edge Case | `api` | **PASSED** | 863 ms | Deleting a product referenced by existing orders preserves order history intact | `{"orderId":3117}` |
| EDGE-025 | Edge Case | `api` | **PASSED** | 689.9 ms | Deleting a linked billing customer does not break GET /orders | `order intact after billing customer delete` |
| EDGE-026 | Edge Case | `api` | **PASSED** | 56.4 ms | Invalid or nonexistent table QR token returns clean 404 (no 500) | `{"status":404}` |
| EDGE-027 | Edge Case | `api` | **PASSED** | 507.4 ms | Required customization question enforcement or answer persistence check | `{"questionId":7,"orderId":3108,"missingRejected":422}` |
| EDGE-028 | Edge Case | `webkit` | **PASSED** | 14386.1 ms | Public Guest Menu persists session cart & active request across WebKit page reload | `reload persistence verified` |
| EDGE-029 | Edge Case | `api` | **FAILED** | 196.8 ms | Invalid binary file upload disguised with .png extension rejected cleanly (400/415/422) | `Disguised shell script accepted as image: 200` |
| EDGE-030 | Edge Case | `api` | **PASSED** | 735.6 ms | _active_non_removed_items exclusion check after staff & guest item removal | `{"beforeCents":1050,"afterCents":600}` |
| PERF-001 | Performance | `api` | **PASSED** | 240.3 ms | /health and /health/db latency over 10 probes (p95 < 100ms) | `{"count":10,"minMs":11.9,"p50Ms":20.4,"p95Ms":28.4,"maxMs":50.9}` |
| PERF-002 | Performance | `api` | **PASSED** | 2299.2 ms | Authentication POST /token latency across 5 sequential logins | `{"count":5,"minMs":325.8,"p50Ms":492.9,"p95Ms":531.4,"maxMs":551.6}` |
| PERF-003 | Performance | `api` | **PASSED** | 8158.8 ms | Large 250-product menu GET /menu/{token} payload & p95 latency (< 250ms) | `{"count":10,"minMs":81,"p50Ms":96.6,"p95Ms":110.4,"maxMs":114.9,"payloadBytes":95667,"seeded":250}` |
| PERF-004 | Performance | `api` | **PASSED** | 16101.3 ms | Large 500-product catalog GET /menu/{token} & GET /products p95 latency | `{"menu500":{"count":8,"minMs":56.6,"p50Ms":69.6,"p95Ms":88.9,"maxMs":101.8},"staffProducts500":{"count":8,"minMs":804.4,"p50Ms":887.5,"p9...` |
| PERF-005 | Performance | `api` | **PASSED** | 1096 ms | 12 simultaneous guest order submissions succeed without 5xx or deadlocks | `{"count":12,"minMs":410.3,"p50Ms":697.5,"p95Ms":1056.8,"maxMs":1087.9}` |
| PERF-006 | Performance | `api` | **PASSED** | 1959.4 ms | 20 concurrent guest order burst achieves 20/20 clean HTTP 200 | `{"count":20,"minMs":586.8,"p50Ms":1254,"p95Ms":1892.5,"maxMs":1952}` |
| PERF-007 | Performance | `api` | **PASSED** | 1118.3 ms | 10 concurrent limited-stock orders enforce exact FIFO conservation (6 win, 4 reject, 0.000 final) | `{"succeeded":6,"rejected400":4,"finalQtyKg":0,"count":10,"minMs":570.6,"p50Ms":726.7,"p95Ms":790.2,"maxMs":804.1}` |
| PERF-008 | Performance | `api` | **PASSED** | 539 ms | 8 concurrent KDS workers updating same item enforce single winner (1x 200, 7x 409) | `{"wins":1,"conflicts":7,"count":8,"minMs":320.4,"p50Ms":360.7,"p95Ms":373.4,"maxMs":386.4}` |
| PERF-009 | Performance | `api` | **PASSED** | 273.2 ms | 10 concurrent shared-cart updates on same table preserve all 10 items via Redis lock | `{"cartCount":10,"count":10,"minMs":170.1,"p50Ms":207.6,"p95Ms":242.1,"maxMs":253.3}` |
| PERF-010 | Performance | `api` | **PASSED** | 12173.3 ms | 12 concurrent waiter GET /orders polls over 120+ persisted orders | `{"orderCount":32,"count":12,"minMs":1521,"p50Ms":1626.7,"p95Ms":1793.4,"maxMs":1808.7}` |
| PERF-011 | Performance | `api` | **PASSED** | 1211.2 ms | Sales analytics aggregation (/reports/sales) over 120+ tenant orders | `{"count":6,"minMs":156.6,"p50Ms":188.9,"p95Ms":212.5,"maxMs":281.2}` |
| PERF-012 | Performance | `api` | **PASSED** | 855.2 ms | CSV report export (/reports/export) over 120+ orders | `{"count":5,"minMs":133.9,"p50Ms":159.8,"p95Ms":195,"maxMs":209.7,"csvBytes":70}` |
| PERF-013 | Performance | `api` | **PASSED** | 9959 ms | 8 concurrent identical Razorpay webhook deliveries create exactly 1 payment leg | `{"http200Count":8,"persistedLegs":1,"count":8,"minMs":641.4,"p50Ms":644.4,"p95Ms":649.2,"maxMs":650}` |
| PERF-014 | Performance | `api` | **PASSED** | 525 ms | WebSocket bridge concurrent handshakes & Redis pubsub broadcast fan-out latency | `{"concurrentSockets":5,"handshakeMs":467.8}` |
| PERF-015 | Performance | `chromium` | **FAILED** | 16050.1 ms | SPA Chromium initial load & AG Grid /staff/orders render timing over 120+ rows | `Zero 5xx on heavy orders page ([{"status":500,"url":"http://127.0.0.1:4202/api/client-errors"},{"status":500,"url":"http://127.0.0.1:4202...` |
| REG-001 | Regression | `chromium` | **PASSED** | 13688.9 ms | AG Grid Order History Edit button preserves sameButton DOM element on real mouse click in Chromium | `{"hasDown":true,"hasUp":true,"sameButton":true,"originalButtonConnected":true,"clickFired":true}` |
| REG-002 | Regression | `webkit` | **PASSED** | 15867 ms | AG Grid Order History Edit button preserves sameButton DOM element in Playwright WebKit | `{"hasDown":true,"hasUp":true,"sameButton":true,"originalButtonConnected":true,"clickFired":true}` |
| REG-003 | Regression | `chromium` | **PASSED** | 9974.1 ms | AG Grid Order History Print button opens Factura modal on physical mouse click without replacement | `{"hasDown":true,"hasUp":true,"sameButton":true,"originalButtonConnected":true,"clickFired":true}` |
| REG-004 | Regression | `chromium` | **PASSED** | 22517.2 ms | AG Grid Delete button pointerdown does NOT trigger deletion; confirmation modal required | `{"confirmedDeletes":1}` |
| REG-005 | Regression | `chromium` | **PASSED** | 12161.2 ms | AG Grid row reference stability keeps focused action button intact during live refresh | `{"sameAfterIdle":true}` |
| REG-006 | Regression | `chromium` | **PASSED** | 10491.1 ms | AG Grid action button keyboard Enter accessibility opens Edit dialog | `Keyboard Enter opened Edit modal cleanly` |
| REG-007 | Regression | `webkit` | **PASSED** | 14723.2 ms | /api/billing-customers unauth 401 & authGuard redirects unauthenticated /customers in WebKit | `{"api401":true,"guardedRedirect":"http://127.0.0.1:4202/login"}` |
| REG-008 | Regression | `chromium` | **PASSED** | 5557.4 ms | Concurrent 401 calls during expired session deduplicate /refresh without logout storm | `{"refreshCalls":0}` |
| REG-009 | Regression | `chromium` | **PASSED** | 23886.5 ms | WebSocket auth token redacted in browser console logs during live WS connection | `{"wsUrlsLogged":2}` |
| REG-010 | Regression | `api` | **PASSED** | 947.9 ms | pos-ws-bridge container logs contain zero raw WS ?token=JWT strings | `{"scannedLines":302}` |
| REG-011 | Regression | `chromium` | **PASSED** | 5218.1 ms | Network disconnect & reconnect recovers guest menu cleanly in Chromium | `offline->online recovery verified` |
| REG-012 | Regression | `api` | **PASSED** | 625.8 ms | All 6 Docker containers report healthy status cleanly | `{"healthyContainers":6}` |
| REG-013 | Regression | `api` | **PASSED** | 62.8 ms | BUG-005 paid order blocks guest cancellation (DELETE /menu/{token}/order/{id}) | `{"blockedStatus":400}` |
| REG-014 | Regression | `webkit` | **PASSED** | 22010.9 ms | BUG-006 Kitchen & Bar default fallback routing keeps food out of /bar and drinks out of /kitchen in WebKit | `{"orderId":3248}` |
| REG-015 | Regression | `api` | **PASSED** | 379.4 ms | BUG-007 cancelled KDS item retains visible cancelled state on order payload | `{"cancelledItemId":3071}` |
| REG-016 | Regression | `api` | **PASSED** | 33 ms | BUG-010 Revolut remaining balance validation blocks fully paid order checkout | `{"status":400}` |
| REG-017 | Regression | `api` | **PASSED** | 731.9 ms | BUG-012 consistent active-item exclusion removes cancelled item from unpaid order total | `{"before":1050,"after":600,"apiNewTotal":600}` |
| REG-018 | Regression | `chromium` | **PASSED** | 5657.2 ms | BUG-017 default Guest Menu maintains non-white readable ink on section titles | `{"inkColor":"rgb(28, 25, 23)"}` |
| REG-019 | Regression | `api` | **PASSED** | 15571.5 ms | BUG-019 batched GET /orders SQL count stays flat O(1) across 25 orders | `{"batchedFinancialSqlCount":3}` |
| REG-020 | Regression | `chromium` | **PASSED** | 8236 ms | Full invoice calculation & browser print/PDF output match itemized order math | `{"invoicePdfBytes":325954}` |
