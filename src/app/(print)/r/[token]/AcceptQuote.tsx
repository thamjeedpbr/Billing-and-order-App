"use client";
import { useActionState } from "react";
import { acceptRentalQuote } from "./actions";

/** "Accept this quote": the customer types their name; the shop then confirms the booking. */
export function AcceptQuote({ token }: { token: string }) {
  const [state, act, pending] = useActionState(acceptRentalQuote, null);
  if (state?.ok) return <p className="rounded-xl bg-[#e8f7ee] px-4 py-3 text-[14.5px] font-semibold text-[#166534]">{state.message}</p>;
  return (
    <form action={act} className="flex flex-col gap-2 rounded-xl border border-[#e5e7eb] p-3">
      <input type="hidden" name="token" value={token} />
      <label className="text-[13px] text-[#6b7280]" htmlFor="accept-name">Happy with the quote? Type your name to accept it.</label>
      <div className="flex gap-2">
        <input id="accept-name" name="name" required minLength={2} maxLength={80} autoComplete="name" className="h-10 flex-1 rounded-lg border border-[#d1d5db] px-3 text-[15px]" placeholder="Your name" />
        <button type="submit" disabled={pending} className="h-10 rounded-lg bg-[#1f45d1] px-4 text-[15px] font-semibold text-white disabled:opacity-60">{pending ? "…" : "Accept"}</button>
      </div>
      {state && !state.ok && <p className="text-[13px] text-[#b91c1c]">{state.message}</p>}
      <p className="text-[11.5px] text-[#6b7280]">Accepting does not take any money. The items are booked when the shop confirms.</p>
    </form>
  );
}
