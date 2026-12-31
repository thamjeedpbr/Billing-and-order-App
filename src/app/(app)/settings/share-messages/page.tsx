import { redirect } from "next/navigation";

/** Share messages moved into Settings › Message templates; old bookmarks still land there. */
export default function ShareMessagesPage() { redirect("/settings/message-templates?m=share.bill"); }
