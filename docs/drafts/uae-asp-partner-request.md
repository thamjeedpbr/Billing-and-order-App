# Draft — partner pricing request to UAE ASPs (not sent)

Send from your own email. Fill in the [brackets]. One common letter, then the extra questions for each provider.

| Provider | Where to send | Notes |
|---|---|---|
| A-Cube | partner / sales contact on https://www.acubeapi.com/en/uae (or via the sandbox sign-up https://www.acubeapi.com/en/uae/sandbox) | Pricing page was offline (404) on 4 Dec 2026 |
| Qvalia | partner contact on https://qvalia.com/partner/embedded-peppol/ | Partner model published: e.g. €50/month + €0.06 per message |
| Flick Network | sales@flick.network (seen in their material) | Dubai office |

---

**Subject:** Partner / reseller pricing for UAE e-invoicing — POS and billing software ([product name])

Dear [Provider] team,

We make [product name], a cloud billing, POS and inventory system used by retail shops, restaurants and trading
businesses in the UAE [and Saudi Arabia / India]. We already build PINT AE (UBL 2.1) invoices and credit notes in our
software, and we want to send them through accredited service providers so our customers can meet the e-invoicing
deadlines (1 Jan 2027 and 1 Jul 2027).

We are choosing the providers to build in first and would like to understand your offer for a software vendor:

1. **Partner model.** Can we hold one partner / integrator account and manage many customer businesses (each with its
   own TRN and Peppol ID) under it? Or must each business sign its own agreement with you?
2. **Pricing for partners.** Platform fee, price per document (sent and received), volume tiers, setup or onboarding
   fees, and minimum commitment — **please quote in AED**, including VAT treatment. Does the free allowance of 100 documents a year (MD 168/2026) apply per business under a
   partner account?
3. **Typical customer volumes** for us: [most shops 20–300 B2B invoices a month; a few up to 3,000]; we expect
   [number] UAE businesses in 2027.
4. **What we send.** Can we send our own PINT AE XML as it is? Content type, size limits, idempotency.
5. **Status.** How do we learn "delivered to the buyer" and "reported to the FTA"? Webhooks (signed? retried?) or polling?
   Do you pass on Message Level Status rejections with their rule codes?
6. **Receiving.** Can we receive our customers' supplier invoices by API or webhook? Is receiving charged?
7. **Onboarding.** After the business selects you in EmaraTax, can we register its Peppol ID (0235 + TIN) and check a
   buyer's ID through your API?
8. **Sandbox.** How do we get test access, and is there a test buyer to send to?
9. **Contract terms.** Data location, how long you keep documents, SLA and outage handling, and notice period.

We can share our technical design if helpful. A short call is welcome.

Kind regards,
[Name]
[Role], [Company]
[Phone] · [Website]

---

**Extra questions for A-Cube**
- Your docs show `POST /legal-entities` and outbound / inbound webhooks. Is there a webhook or API field for the FTA
  reporting result, or only the Tax Data Document download?
- Is the 24-hour login token per partner account or per legal entity?
- Is there a participant lookup call?

**Extra questions for Qvalia**
- Does the partner model (e.g. €50/month + €0.06 per message) apply to the UAE, with scheme 0235 registration through the
  Partner API?
- Your webhooks are not retried: is there a "changes since" call we can poll to catch missed ones?
- Can partner sub-accounts receive e-invoices on every tier?

**Extra questions for Flick Network**
- Are webhooks available for the UAE API (v3), and is there a production base URL and participant registration for 0235?
- Your status has both `exchange_status` and `reporting_status`: which values can each take?
- What are the onboarding / integration fees for a software partner, if any?
