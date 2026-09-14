import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";

/** Bare layout for printable documents (receipts, invoices, labels): no app chrome. */
export default async function PrintLayout({ children }: { children: React.ReactNode }) {
  if (!(await getSession())) redirect("/login");
  return <div className="min-h-screen bg-[#e5e7eb] py-4">{children}</div>;
}
