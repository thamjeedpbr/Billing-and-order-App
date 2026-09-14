export default function Loading() {
  return (
    <div className="animate-pulse">
      <div className="mb-3 flex items-center justify-between border-b border-line pb-2"><div className="h-5 w-40 rounded bg-line-soft" /><div className="h-[30px] w-28 rounded bg-line-soft" /></div>
      <div className="mb-2 h-[30px] w-72 rounded bg-line-soft" />
      <div className="rounded-[3px] border border-line bg-white">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-8 border-b border-line-soft last:border-0" />)}</div>
    </div>
  );
}
