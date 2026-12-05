import { NewVersionNotice } from "@/components/shell/NewVersionNotice";

export default function KdsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-white">
      {children}
      <NewVersionNotice />
    </div>
  );
}
