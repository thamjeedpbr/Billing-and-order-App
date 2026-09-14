/** Throw from a service to show a message (optionally against one field) instead of the generic "Something went wrong". */
export class AppError extends Error {
  code?: string;
  constructor(message: string, public field?: string, code?: string) { super(message); this.code = code; }
}
