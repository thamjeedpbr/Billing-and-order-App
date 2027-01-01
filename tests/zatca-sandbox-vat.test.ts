import "../src/lib/env/load";
import { describe, it, expect, vi, afterEach } from "vitest";
import { SANDBOX_VAT, sandboxVatProblem } from "../src/lib/zatca/api";
import { zatcaOnboard } from "../src/lib/services/zatca";
import { AppError } from "../src/lib/errors";

/**
 * The developer sandbox gives every device ZATCA's sample certificate (VAT 399999999900003): set up there with any other
 * VAT number, the compliance samples fail with certificate-permissions and the old device stays. The app refuses first.
 */
describe("sandbox VAT number", () => {
  it("only the sample VAT number in the sandbox; any valid one elsewhere", () => {
    expect(sandboxVatProblem("sandbox", SANDBOX_VAT)).toBeNull();
    expect(sandboxVatProblem("sandbox", ` ${SANDBOX_VAT} `)).toBeNull();
    expect(sandboxVatProblem("sandbox", "310122393500003")).toMatch(/choose Simulation/);
    expect(sandboxVatProblem("simulation", "310122393500003")).toBeNull();
    expect(sandboxVatProblem("production", "310122393500003")).toBeNull();
  });
});

const url = process.env.DATABASE_URL; // tests/setup-db.ts: the test database, or "" (skipped)
const run = url ? describe : describe.skip;

run("setting up a sandbox device with another VAT number", () => {
  afterEach(() => vi.restoreAllMocks());
  it("is refused on the VAT field before anything is sent to ZATCA", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const input = { env: "sandbox" as const, otp: "123345", commonName: "POS-1", serialNumber: "1-Quikpair|2-POS|3-0001", orgUnit: "Main", invoiceTypes: "1100" as const, locationId: null,
      seller: { name: "Biz Trading", vatNumber: "310122393500003", crn: "1010010000", industry: "Retail", address: { street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "" } } };
    const err = await zatcaOnboard(1, 1, input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).message).toMatch(/only accepts ZATCA's sample VAT number 399999999900003/);
    expect((err as AppError).field).toBe("vatNumber");
    expect(fetch).not.toHaveBeenCalled();
  });
});
