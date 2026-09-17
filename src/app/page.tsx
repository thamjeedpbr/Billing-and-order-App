import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { landingPath } from "@/lib/auth/landing";

export default async function Home() {
  const s = await getSession();
  redirect(s ? await landingPath(s) : "/login");
}
