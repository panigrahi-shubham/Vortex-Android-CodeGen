# Benchmark: 20 planted bugs in StockPilot

StockPilot is a demo app for tests. The benchmark builds it twice: as it is, and as a copy with 20 bugs. Then the same cases run on both, through the MCP server, on an Android emulator.

## Result

The last run, on 31 December 2026, on an Android 14 emulator of GitHub:

| | Result |
| --- | --- |
| Planted bugs found | **20 of 20** |
| False alarms | **0** (0 that Vortex called certain, 0 marked "maybe") |
| Flaky tests | **1** of 8 verifications |
| Tests written by Vortex | 3 of 4 VERIFIED on the original app, 4 of 4 said POSSIBLE APP BUG on the app with the bugs |
| Time | 24 minutes for both builds, 178 actions, 18 approvals |
| Real faults of StockPilot found on the way | 1: Login: "Forgot password?" is cut off at the right edge |
| Where | 2026-12-31, emulator, Android 14, StockPilot 283879b596ad4ce1f1b6a12583de874df8010668, Vortex 6.0.0-beta.1 |

**Do not read this as "Vortex finds every bug".** Vortex was corrected between the runs, with these same 20 bugs. All runs:

| Run | Bugs found | False alarms | Flaky tests | Time | What happened |
| --- | --- | --- | --- | --- | --- |
| 1 | 3 of 20 | 50 | 3 of 4 | 14.2 min | The script got lost, and Vortex could not read dialogs. |
| 2 | 17 of 20 | 2 | 2 of 8 | 25.9 min | After those were fixed. |
| 3 | 20 of 20 | 0 | 1 of 8 | 20.3 min | A tap on a field pressed "Buy now", which lay over it. Vortex now asks first. |
| 4 | 17 of 20 | 0 | 1 of 8 | 27.1 min | A new safety check also stopped a harmless "Add to cart", and a notice came after Vortex had stopped watching. |
| 5 | 17 of 20 | 2 | 1 of 8 | 22.6 min | The first correction of that check did not work. |
| 6 | 20 of 20 | 0 | 1 of 8 | 24 min | After the correction was checked with the screens of runs 4 and 5. |

The numbers can change from run to run, because an emulator is sometimes faster and sometimes slower. Only one run has been made with the last version.

The one **flaky** test is a correct answer: the test "bulk price" presses Enter so soon after typing that StockPilot sometimes has not taken in the number yet.

### Each bug in the last run

| Bug | What was wrong | Result | What Vortex showed |
| --- | --- | --- | --- |
| email-format | The login takes an email without "@" | found | no message about the address, but "Incorrect email or password. 2 attempts left." |
| footer-overlap | The version number lies on top of "Terms of Trade" on the login screen | found | overlap (yes): "By signing in you agree to our Terms of Trade" and "v2.5.0 (250) · Android" lie on top of each other (92% of the smaller one). |
| reset-no-way-back | After "Send reset link" the button "Back to sign in" is gone | found | button: The button "Back to sign in" is in "reset link sent", but not now. |
| credit-cut-off | The credit limit in the account does not fit into its box | found | cut_off (maybe): The box of "₹5,00,000" is too narrow for its text, so a part of it is not shown. |
| sort-reversed | Sorting by the lowest price starts with the highest price | found | the first prices are 2910.96, 2661.67 |
| sku-search | Searching for a SKU finds nothing | found | the product SKU-10009 is not found |
| tier-price | The bulk price for 10 units starts only at 11 units | found | 10 units cost ₹4,544.70, not ₹4,408.40 |
| moq-ignored | Fewer units than the minimum order quantity can be added | found | 5 units can be added: Cart, 5 \| Added 5 × 1 × 10 kg bag to cart \| VIEW CART |
| delivers-to-delhi | The product page promises delivery to Delhi, which is not served | found | the answer is "Delivery to Baroda House, Central Delhi by Sun, 3 Jan. Free above ₹10,000. ✓ India Post" |
| copy-crash | Copying the SKU crashes the app | found | crash: TypeError: Cannot read property 'trim' of undefined |
| endless-loading | Products that are out of stock never open: the page loads forever | found | STILL_LOADING: Still loading after 12.6 s ("Loading…"). |
| delivery-fee | Delivery costs ₹250 also above ₹10,000 | found | delivery is ₹250 |
| total-without-delivery | The total leaves out the delivery fee | found | the total is ₹2,863.16, not ₹3,113.16 |
| coupon-minimum | DIWALI25 works below its minimum of ₹25,000 | found | the coupon is accepted |
| min-order | An order below ₹2,000 can go to checkout | found | the button "Checkout" can be pressed |
| one-stays-unread | "Mark all read" leaves one notification unread | found | the title still says "1 unread" |
| cart-forgotten | The cart is empty after the app was closed | found | the cart is empty |
| offline-silent | Without internet the app says nothing | found | no message that the internet is gone |
| help-jumps | A notice pushes the help page down after it was already shown | found | CONTENT_JUMPED: "faq-list" and 24 more jumped down by 15% of the screen after the screen was already shown. Someone could tap the wrong thing. |
| reports-blank | The purchase reports open an empty screen | found | BLANK_SCREEN: The app ends on an empty screen (seen for 0.7 s). |

### Tests that Vortex wrote and verified

| Test | App | Verdict | Why |
| --- | --- | --- | --- |
| bulk price | original | FLAKY | Run 2 passed and run 3 failed, with the same app and the same steps. It failed at step 18. Check "product-total" (text) |
| free delivery | original | VERIFIED | Passed 3 times in a row, failed when "FREE" was changed to "FREE (changed by Vortex)", checks a real result, and has pictures. |
| cart total | original | VERIFIED | Passed 3 times in a row, failed when "₹3,113.16" was changed to "₹3,113.16 (changed by Vortex)", checks a real result, and has pictures. |
| minimum order | original | VERIFIED | Passed 3 times in a row, failed when "disabled" was changed to "enabled", checks a real result, and has pictures. |
| bulk price | with bugs | POSSIBLE APP BUG | The app does not show what the business rules says, twice in a row, at step 18. Check "product-total" (text). |
| free delivery | with bugs | POSSIBLE APP BUG | The app does not show what the business rules says, twice in a row, at step 21. Check "cart-delivery" (text). |
| cart total | with bugs | POSSIBLE APP BUG | The app does not show what the business rules says, twice in a row, at step 17. Check "cart-bottom-total" (text). |
| minimum order | with bugs | POSSIBLE APP BUG | The app does not show what the business rules says, twice in a row, at step 17. Check "cart-checkout-button" (disabled). |

## What it measures, and what it does not

- **No AI takes part.** A script does what an AI program would do: it calls the same tools and compares the answers with expected results that are written down before. So this shows whether Vortex's evidence and rules make a bug visible. It does **not** show whether an AI would think of the right case by itself.
- The person who chose the bugs also wrote the cases. Real bugs are less convenient, so expect fewer finds in your own app.
- **Found** means: the case named the bug in the app with the bugs, and said nothing of the kind about the original app.
- **False alarm** means: anything that a case, `check_screen` or `do_action` called wrong in the original app, and anything that a case without a bug said about the app with the bugs. Real faults of the original app are listed on their own; a person looked at their pictures.
- **Flaky** counts the answer FLAKY of `verify_test`.
- **Vortex was improved with this benchmark.** The runs showed gaps, such as dialogs that Vortex could not read and many false alarms. The rules were then corrected, and the same bugs were used again. So the numbers show that these bugs are found now. They are not a promise for bugs that Vortex has never seen.
- The script opens some screens by their link, which saves time. The questions for approval are answered by the script, and only for the steps that the cases need.

## The bugs and the cases

- The bugs are in [`bench/stockpilot/bugs.ts`](../bench/stockpilot/bugs.ts). They go into a temporary copy. The StockPilot repository is only read, never changed.
- The cases and their expected results are in [`bench/stockpilot/cases.ts`](../bench/stockpilot/cases.ts). The results come from StockPilot's own FAQ, README and coupon texts, not from what the app shows.

## Run it

GitHub runs it on the branch `mcp-server` when something in `bench/` changes: **Actions → StockPilot benchmark**. The report is on the page of the run, with all pictures as a download.

On your own phone, download `stockpilot-apps` from that page and unpack it. **It deletes the data of StockPilot on the phone.** An installed StockPilot from another source must be removed first, because Android does not replace an app that was signed by someone else.

```bash
npm run bench:stockpilot -- --serial YOUR_SERIAL --clean apks/clean.apk --buggy apks/buggy.apk --results benchmark-results
```
