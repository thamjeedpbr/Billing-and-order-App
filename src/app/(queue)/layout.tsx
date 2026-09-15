export default function QueueLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-white font-sans antialiased overflow-hidden select-none">
      {children}
    </div>
  );
}
