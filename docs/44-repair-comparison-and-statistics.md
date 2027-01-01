# 44 — Repair workflow against Quikpair, and how the statistics work

**2027-01-01.** Two checks in one report: every repair feature here against Quikpair (backend and frontend code, read only), and whether the figures above each list and in the reports are right. Statistics defects found were fixed the same day; missing repair features are listed for a decision, not built.

How it was checked: by reading both code bases, and by tests on a local database (`tests/list-statistics.test.ts`). Quikpair itself was not run.

## 1. In short

- **Repair:** everything needed from taking an item in to handing it back is here. We do more on money, warranty, approval, quality check, branches and privacy. Quikpair has nine things we don't (§3); three are worth building first.
- **Statistics:** the Sales tiles ignored every filter. So did Purchases, and parts of Feedback, Orders, Used devices and Rentals. Fixed (§4).
- **Reports:** dates, totals and rows come from one filtered result, and they match the lists. One report was wrong, Repair › Daily trend. Fixed (§5).

## 2. Repair, feature by feature

*Same* = both do it. *Better here* / *Different* / *Missing here* say how.

### Taking the item in
| Feature | Quikpair | Here | Result |
|---|---|---|---|
| Several items for one customer | Yes | Yes, each with its own promised date and technician | Better here |
| Quantity per item (5 of the same charger) | Yes | One job per item | **Missing here** |
| Serial / IMEI | One | Two, with the item's own history found from it | Better here |
| Problems, accessories, risks | Chips | Chips, changing with the item type, plus "not handed in" | Better here |
| Item types and their own boxes | No | Yes (registration no., kilometres …) | Better here |
| Screen lock | Kept | Kept encrypted; each look is logged | Better here |
| Customer's own warranty | Text and expiry | Same | Same |
| Estimate, promised date, notes, technician | Yes | Yes, plus priority with its own hours | Better here |
| Advance at intake | No, money only after delivery | Yes | Better here |
| Backdated intake | Yes | Yes, with permission | Same |
| Prices filled in by model | No | Repair price list | Better here |
| Agent who brought the job | Yes, with a percent typed per job | Yes, percent from the commission rules | Different |
| Import old jobs from Excel | No | Yes | Better here |

### Working on it
| Feature | Quikpair | Here | Result |
|---|---|---|---|
| Statuses | 8 fixed | 9, with your own names; adds Diagnosing and Waiting for approval | Better here |
| "Completed" before "Ready" | Yes | One step, Ready | Different |
| Undo a delivery | Status goes back | Delivered stays; use Edit bill, Came back or Claim warranty | Different, safer for the books |
| Photos with a status | Up to 10 | Yes | Same |
| Save and print, save and WhatsApp | Yes | Yes | Same |
| Change many jobs at once | Yes | Per batch: status, deliver, take money | Same |
| Stock parts | Stock leaves when added | Stock leaves at delivery, with its real cost | Different |
| Change the cost of a stock part on the job | Yes | No; cost comes from the purchase | Different, on purpose |
| Oldest serial picked by itself | Yes | Staff pick the serial | **Missing here** |
| Part bought outside | Yes | Yes, with its cost | Same |
| Discount and tax per part | Yes | Yes, plus a discount on the job | Same |
| Customer approves a higher price | No | On the link, asked again if it rises | Better here |
| Quality check and sign-off, work time, parts to order, pickup and drop | No | Yes | Better here |
| Board by status, customer follow-up list | No | Yes | Better here |

### Money and handing back
| Feature | Quikpair | Here | Result |
|---|---|---|---|
| Payment | Only after delivery | Advance any time, rest at delivery, or later | Better here |
| Refund | Up to the amount paid | Same, also from the advance | Same |
| Price lowered below what was paid | Refund, other dues or wallet | Give back or keep as advance | Same, without "other dues" in one step |
| Delete a job with money on it | Asks what to do with the money | Cancel the job; delete only an untouched one | Different |
| Signature, part warranty, warranty claims with history | No | Yes | Better here |
| Came back | Re-entry mark | Linked job, free under warranty | Better here |
| Return unrepaired with a checking charge | No charge step | Yes | Better here |
| Move a job to another branch | No | Yes | Better here |

### Customer side
| Feature | Quikpair | Here | Result |
|---|---|---|---|
| Tracking | Ticket number alone, any shop; or a mobile number, which lists up to 50 repairs with phone, email, notes and payments | Secret link, or job number with the last 4 digits of the mobile | **Better here.** Don't copy theirs: anyone can guess a number and read a customer's details |
| Automatic WhatsApp messages | 9 events | The same events, plus warranty ending | Same |
| Customer asks for status, balance or bills by WhatsApp and is answered | Yes | No | **Missing here** |
| Staff find, update and book repairs by WhatsApp | Yes | No; the AI connector does this in a chat app | **Missing here** |
| Feedback | Stars, 6 questions, edit for 30 days, follow-ups | Same, and you choose the questions | Better here |
| Bill on the feedback page | Download | Link to the bill | Same |
| Video of the repair | Recorded, and live | Recorded | **Live is missing here** |

### Printing, list and alerts
| Feature | Quikpair | Here | Result |
|---|---|---|---|
| Job card | 2 templates, thermal | A4, compact, A5, 80 mm, and your own layouts | Better here |
| Stickers | Choose fields and quantity | Design your own layout | Same |
| Terms before and after the repair | Two texts | Two texts | Same |
| List filters | Customer, staff, dates, problem, paid, resolved | Same, plus item type, branch and warranty | Better here |
| Filters shown as chips you can remove | Yes | No on repairs (Rentals has them) | **Missing here** |
| Alert on the phone: job given to you, job ready | Yes, and every other status change | Yes, those two (built 2027-01-01) | Same for these two |
| Scan to open a job | Yes | Yes | Same |
| Tiles above the list | No | No; the tabs carry the counts | Same |

### Reports
| Feature | Quikpair | Here | Result |
|---|---|---|---|
| Reports | 3: summary, by status, by technician | 13, including profit, parts, warranty, ageing, came back and repair time | Better here |
| Workload per technician | Yes | Open jobs on Technician performance | Same |
| Correctness | Revenue and profit can include jobs not delivered yet; "waiting for parts" and "ready" are left out of ageing | Delivered bills only; every open status is aged | Better here |

## 3. What is missing here, in the order I would build it

1. ~~**Phone alert for the technician** when a job is given to them, and for the counter when one is ready.~~ Built 2027-01-01: modules/repair.md §Phone alerts.
2. **Customer WhatsApp replies**: status, balance and bill. The inbox exists; it needs Meta's approval of the flow.
3. **Removable filter chips** on the repair list. Small; Rentals already has them.
4. **Quantity per item**, for shops that take in many of the same thing.
5. **Oldest serial picked by itself**, which staff can still change.
6. **Staff WhatsApp**: find and update a job.
7. **Agent percent typed per job.**
8. **"Put it on other dues"** when a bill is lowered.
9. **Live video.** Large; already listed as later in docs/30.

Not recommended: tracking by number alone, undoing a delivery, and editing a stock part's cost on the job.

## 4. How the statistics work now

**The rule:** figures above a list describe the rows in the list. With no filter on, they show what the shop wants to see at a glance. A "day" is the shop's own day, including *The day starts at*.

| Page | No filter | With a filter | Before today |
|---|---|---|---|
| **Sales** | Today, This month, Still to collect, Kept for later | The bills shown: total and count, Collected, Still to collect, Kept for later | **Wrong:** never changed |
| **Purchases** | Still to come, Worth, You owe suppliers | The purchases shown: total and count, Paid, You owe, Still to come | **Wrong:** never changed, and one-branch staff saw every branch's figures |
| **Orders** | Counts now | Same counts under the filters; "Online, to accept" always counts all, as it is an alert | **Wrong:** ignored the filters |
| **Feedback** | All answers | Follow dates, kind, staff and search. Stars don't change the average, because the star bars are where you pick them | **Partly wrong:** only dates counted; tab counts ignored even those |
| **Used devices** | Count per tab | Follows search and filters. Type tabs always count every status | **Wrong:** ignored them |
| **Rentals** | Count per tab | Follows filters and search | **Partly wrong:** ignored the search |
| **One account** | Current balance | "Balance on" the last date, "Balance before" the first | **Wrong name:** an old balance was called Current |
| **Expenses, returns, repairs, stock, lanes** | | Follow the filters | Right already |
| **Customers, suppliers, investors** | Balances of everyone | The same, on purpose: the tiles say "Total" | Right, by design |
| **Dashboard** | Today and this month | The period chosen drives the chart and top lists | Right, by design |

Also fixed:
- **Still to collect** and **You owe suppliers** opened only the bills with nothing paid, so the list added up to less than the tile. They now open *To collect* / *To pay*, a new tab holding not paid and part paid together.
- **Kept for later** counted other people's kept bills for staff who can only see their own.
- A cancelled purchase no longer shows under Not paid.

## 5. Reports

Each report builds its rows, totals and top figures from the same filtered result, so they can't disagree. Long reports show the first rows but total all of them. Tested for the same dates: the Sales, Daily sales, Purchases and Expenses reports give the same totals as their lists.

**Fixed**
- **Repair › Daily trend** put a job taken in at 1:30 am on the wrong day when the day starts at 4 am, and moved a cancelled job to the day of its last note or edit.
- **Repair list dates and the dashboard's repair figures** used midnight while the reports used the shop's day.
- **Feedback dates**: the same.
- **Money › Expense head "Paid this month"** and **Super admin › sales this month** began the month a few hours off.

**Not errors, but they look like differences**
- The dashboard's *Sales today* is after returns; the Sales list shows bills before returns.
- *Parts used* is before the job's discount; *Repair profit* is after it.
- Lists say *This week* (since Monday); reports say *Last 7 days*.
- Ages and "days to repair" count calendar days, whatever hour the shop's day starts. Tax and account books do too.

## 6. For developers

`saleListKpis` / `purchaseListKpis` reuse the list's own `where`, so a new filter reaches the tiles by itself. `payment=owing` is due + partial. `tabCounts(db, session, f)`, `rentalCounts(session, f, q)`, `salesOrdersKpis(session, q)` and `feedbackSummary(db, session, filter)` take the list's filter. A new tile row must do the same, and its `<Suspense>` needs a key made from the filters. No migration, no new permission.
