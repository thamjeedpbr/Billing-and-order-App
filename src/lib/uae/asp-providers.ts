/**
 * The Ministry of Finance's list of eInvoicing Accredited Service Providers (Ministerial Decision 168 of 2026), as
 * published on mof.gov.ae on 24 Nov 2026 — 88 providers, alphabetical. Only names: how each one takes invoices is
 * set up per business in Settings › UAE VAT & e-invoicing (lib/uae/asp.ts), or comes from ASP_PRESETS once known.
 */
export const ASP_LIST_DATE = "2026-11-24";
export const ASP_PROVIDERS = [
  "Advintek Consulting Services LLC", "Amazon Web Services EMEA SARL (Branch)", "Ardentax IT Solutions - FZCO", "Avalara Gulf Technologies LLC",
  "Azdan Business Analytics", "Azentio Software Orion (Middle East) FZ-LLC", "BBIT Accqrate Technology FZCO", "BDO Digital Solutions FZ-LLC",
  "Bee Aura Tech FZ LLC", "Casim L.L.C-FZ", "Chaturvedi Software House L.L.C", "Citytech Software DMCC", "Cloud Consulting LLC-FZ (DocFlow)",
  "Comarch Middle East FZ LLC", "Complyance Electronics L.L.C", "Covoro AI – FZCO", "Cygnet Digital IT Solution L.L.C", "Dariba Technologies LLC",
  "Data Hub Integrated Solutions Moro LLC", "Defmacro Software DMCC (ClearTax)", "Deloitte & Touche - M E", "Dofort Biztech L.L.C",
  "DP World Digital GCC FZE", "Ecosio Emea Information Technology Services - FZCO", "EDICOM Middle East Services",
  "ELITE COMPUTER SYSTEMS AND SOFTWARE DESIGNING - L.L.C", "EY Consulting LLC", "Flick Network L.L.C", "Focus Softnet",
  "Fonoa Gulf Technology Services LLC", "Fyient Line Technology LLC", "Fynamics Techno Solutions – FZCO", "Gaambit Global Audit & Advisory Services LLC",
  "Global Experts of Information Technology Consultants", "GSS Management Consultancy", "Hamt Information Technology L.L.C (EVATRA)",
  "Hamwi Computer Software", "Infinite IT Solutions FZCO", "Infocus Technologies L.L.C-FZ", "Information Dynamics LLC", "InvoiceNow biz - F.Z.C",
  "InvoiceQ For Information Technology Limited", "KASA Advisory Services", "KGRN Chartered Accountants", "KPI Suitetech DMCC",
  "LightIdea Information Technology L.L.C", "Mac & Ross Chartered Accountants LLC", "Marmin AI Software Design LLC", "McBitss Technologies CO LLC SOC",
  "Microvista Technologies LLC", "Moore JFC Consulting LLC", "Namiri Technology Services L.L.C", "New Age Software Limited",
  "Osmena Information Technology L.L.C", "Orchida Soft Computer Systems LLC", "Oxinus Holding Limited", "PACT Software Services LLC",
  "Pagero Gulf FZ-LLC", "Platform ACube Technologies LLC (A-Cube)", "Qvalia Technologies", "Ravera EInvoicing Services - FZCO",
  "Resilience Tax Consultant LLC", "RTC Novatech Solutions", "SAP Middle East & North Africa LLC", "Samsotech LLC", "Skill Quotient Technologies",
  "SNB Accounting Management & Tax Consultancy LLC", "Spendconsole FZ LLC", "SunTec (Xelerate) Business Solutions DMCC", "Suntech Business Solutions DMCC",
  "Tally Software Solutions FZCO", "TAXILLA FINOPS 360 – FZCO", "Tax Star L.L.C-FZ", "Taxlabs.ai", "Techventures Information Technology Services",
  "TronStride FZC", "UHY James Advisory LLC", "Unified SSK Information Technology L.L.C", "UTC Information Technology Network Services Co. L.L.C.",
  "VATit Consultant Gulf Ltd", "Veutel International FZC LLC", "Victorian Fin Technology L.L.C", "Vostok Trading LLC", "Wafeq FZ-LLC",
  "Webtel Technologies solutions- FZCO", "Young Global Technologies L.L.C-FZ", "Zennovate IT Solutions", "Zoho Software Trading LLC",
] as const;
