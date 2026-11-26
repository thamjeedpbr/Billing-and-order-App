"use client";
import { startTransition, type FormEvent } from "react";

/**
 * Submit a form to a `useActionState` action without React clearing it.
 *
 * React 19 resets every uncontrolled field (`defaultValue`) after a `<form action={…}>` submit finishes, so a server
 * error (a mobile number already taken, a bad GSTIN) wiped what the user had typed. Calling the action from
 * `onSubmit` inside a transition keeps the same pending state and result but leaves the fields as they were.
 * The browser's own checks (`required`, `type="email"`) still run first: `submit` only fires once they pass.
 *
 *   <form onSubmit={keepFields(formAction)} …>
 *
 * `before` runs first and may return false to stop the submit (for example to ask for confirmation).
 */
export function keepFields(formAction: (fd: FormData) => void, before?: (e: FormEvent<HTMLFormElement>) => boolean | void) {
  return (e: FormEvent<HTMLFormElement>) => {
    if (before && before(e) === false) { e.preventDefault(); return; }
    e.preventDefault();
    startTransition(() => formAction(formDataOf(e)));
  };
}

/** The form's values plus the button that submitted it (its name/value), as a native submit would send. */
export function formDataOf(e: FormEvent<HTMLFormElement>): FormData {
  const submitter = (e.nativeEvent as SubmitEvent).submitter;
  try { return new FormData(e.currentTarget, submitter ?? undefined); } catch { return new FormData(e.currentTarget); }
}

/** Send already-collected values to the action later (after a confirm dialog), without a form reset. */
export function submitLater(formAction: (fd: FormData) => void, fd: FormData) {
  startTransition(() => formAction(fd));
}
