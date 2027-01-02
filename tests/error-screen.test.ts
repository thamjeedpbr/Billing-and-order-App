import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import AppError from "@/app/(app)/error";
import { ForbiddenError, ReadOnlyError } from "@/lib/auth/session";

// what the browser gets in production: the message is hidden, only the digest arrives
const sent = (e: Error & { digest?: string }) => Object.assign(new Error("hidden"), { digest: e.digest });
const screen = (error: Error) => renderToStaticMarkup(createElement(AppError, { error, retry: () => {} }));

describe("the error screen says why", () => {
  it("the website was updated while the screen was open: not saved, reload", () => {
    const html = screen(new UnrecognizedActionError("Server Action was not found"));
    expect(html).toContain("The app was updated");
    expect(html).toContain("was not saved");
    expect(html).toContain("Reload");
    expect(html).not.toContain("Try again"); // it would keep the old version running
  });
  it("no permission: ask the admin, nothing about the plan", () => {
    const html = screen(sent(new ForbiddenError("stock.adjust.view")));
    expect(html).toContain("Ask your admin");
    expect(html).not.toContain("plan");
  });
  it("read-only plan: the Subscription link", () => {
    const html = screen(sent(new ReadOnlyError("stock.adjust.create")));
    expect(html).toContain("read-only");
    expect(html).toContain("/settings/subscription");
  });
  it("any other fault doesn't blame access or the plan", () => {
    const html = screen(Object.assign(new Error("hidden"), { digest: "330095449" }));
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Try again");
    expect(html).not.toMatch(/access|plan|admin/);
  });
});
