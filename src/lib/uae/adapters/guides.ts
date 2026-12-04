/**
 * How to connect each built-in provider: its plans, where to sign up, and the steps — shown next to the account form
 * (Super admin), the company's own-provider keys and the company's Settings card. Prices are what the provider's public
 * page said on 2026-12-04 (docs/37 §6.7); the link is the place to check today's.
 */
export type ConnectGuide = {
  name: string;
  plans: { url: string; summary: string };
  signup: { url: string; label: string };
  docsUrl: string;
  /** What to type into Quikpair, in the provider's words. */
  fields: string;
  steps: string[];
  /** One account for many companies (Quikpair's provider) — how that works at this provider. */
  forMany: string;
};

export const CONNECT_GUIDES: Record<"acube" | "qvalia", ConnectGuide> = {
  acube: {
    name: "A-Cube",
    plans: { url: "https://www.acubeapi.com/en/", summary: "No public UAE prices — ask A-Cube for a quote. The sandbox is free, with no obligation to buy." },
    signup: { url: "https://www.acubeapi.com/en/sandbox", label: "Open a free A-Cube sandbox" },
    docsUrl: "https://docs.acubeapi.com/documentation/gov-ae/",
    fields: "A-Cube login email and password (the ones you sign in to dashboard.acubeapi.com with).",
    steps: [
      "Open a free sandbox at acubeapi.com/en/sandbox: enter your email, activate it from the mail, set a password.",
      "In Quikpair add the account with that email and password, Mode: Test, then press Test connection.",
      "In the A-Cube dashboard add the company as a legal entity by its TIN (the first 10 digits of its TRN). In the sandbox use “Simulate onboarding”.",
      "For live: sign A-Cube's contract, have the company choose A-Cube in EmaraTax (E-INVOICING), then switch the account to Live with the production login.",
    ],
    forMany: "One A-Cube account holds many companies as legal entities — fits “Quikpair's provider”. Partner prices are by quote.",
  },
  qvalia: {
    name: "Qvalia",
    plans: { url: "https://qvalia.com/pricing/", summary: "Connect Medium €39 / month (100 messages, API, sandbox, webhooks) is the smallest plan with the API; Connect Large €99 / 1,000; up to €899 / 30,000. Connect Small (€9) has no API. Partners: about €50 / month + €0.06 a message." },
    signup: { url: "https://app.qvalia.com/#/signup?paymentPlan=SC_MEDIUM", label: "Sign up for Qvalia Connect Medium" },
    docsUrl: "https://api.qvalia.io/",
    fields: "Qvalia account registration number and an API key (Qvalia portal › API & SFTP settings). On a partner account: the partner number and the partner key.",
    steps: [
      "Sign up on Connect Medium or a bigger plan (the API isn't in Small) — or, to serve many companies, ask Qvalia support for a partner number and key.",
      "In the Qvalia portal open API & SFTP settings and create a Test key (copy it — it is shown once). Later create a Production key the same way.",
      "In Quikpair add the account: the account number (or partner number) and the key, Mode: Test, then press Test connection.",
      "Partner account: for each company, Qvalia makes a child account — type its number in “Company at the provider” on the company's E-invoicing tab.",
      "For live: the company chooses Qvalia in EmaraTax (E-INVOICING); switch the account to Live with the Production key.",
    ],
    forMany: "Partner model: one partner account, a child account per company, priced per message — the only public reseller price found (about €50 / month + €0.06 a message).",
  },
};

export const connectGuideOf = (adapter: string | null | undefined): ConnectGuide | null =>
  adapter === "acube" || adapter === "qvalia" ? CONNECT_GUIDES[adapter] : null;
