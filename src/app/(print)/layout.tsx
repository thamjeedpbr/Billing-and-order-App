/** Bare layout for printable / public documents (receipts, statements): no app chrome. Auth is enforced per page. */
export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-[#e5e7eb] py-4">{children}</div>;
}
