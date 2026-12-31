import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

// Screens render the box inside their own <form>. A form of its own there (or a submit button) makes the browser close
// the box without the action going ahead, or submits the screen's form.
describe("ConfirmDialog inside a form", () => {
  for (const danger of [true, false]) for (const reasonLabel of [undefined, "Why?"]) {
    it(`has no form and no submit button (danger ${danger}, reason ${!!reasonLabel})`, () => {
      const html = renderToStaticMarkup(createElement(ConfirmDialog, { open: true, title: "T", message: "M", danger, reasonLabel, onConfirm: () => {}, onCancel: () => {} }));
      expect(html).not.toContain("<form");
      const buttons = html.match(/<button[^>]*>/g) ?? [];
      expect(buttons).toHaveLength(2);
      for (const b of buttons) expect(b).toContain('type="button"');
    });
  }
});
