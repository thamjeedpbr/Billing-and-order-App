import { describe, it, expect } from "vitest";
import { breakup, pickRule, supplyTypeFor, type Rule } from "../src/lib/services/tax";

const rules: Rule[] = [
  { supplyType: "intra_state", customerType: null, locationId: null, effectiveFrom: "1900-01-01", effectiveTo: null, priority: 0, components: [{ component: "CGST", rate: 9 }, { component: "SGST", rate: 9 }] },
  { supplyType: "inter_state", customerType: null, locationId: null, effectiveFrom: "1900-01-01", effectiveTo: null, priority: 0, components: [{ component: "IGST", rate: 18 }] },
  { supplyType: "export", customerType: null, locationId: null, effectiveFrom: "1900-01-01", effectiveTo: null, priority: 0, components: [] },
  { supplyType: "intra_state", customerType: null, locationId: null, effectiveFrom: "2026-10-01", effectiveTo: null, priority: 5, components: [{ component: "CGST", rate: 6 }, { component: "SGST", rate: 6 }] },
];

describe("tax engine", () => {
  it("derives supply type from state codes and GST type", () => {
    expect(supplyTypeFor({ locationStateCode: "32", placeOfSupplyStateCode: "32" })).toBe("intra_state");
    expect(supplyTypeFor({ locationStateCode: "32", placeOfSupplyStateCode: "29" })).toBe("inter_state");
    expect(supplyTypeFor({ locationStateCode: "32", placeOfSupplyStateCode: "29", contactGstType: "export" })).toBe("export");
  });
  it("picks intra vs inter and honours effective dates/priority", () => {
    const ctx = { customerType: "unregistered" as const, locationId: 1 };
    expect(pickRule(rules, { ...ctx, supplyType: "intra_state", date: "2026-09-14" })!.components[0]!.rate).toBe(9);
    expect(pickRule(rules, { ...ctx, supplyType: "inter_state", date: "2026-09-14" })!.components[0]!.component).toBe("IGST");
    expect(pickRule(rules, { ...ctx, supplyType: "intra_state", date: "2026-10-05" })!.components[0]!.rate).toBe(6);  // rate change kicked in
    expect(pickRule(rules, { ...ctx, supplyType: "sez", date: "2026-09-14" })!.components.length).toBe(0);
  });
  it("splits inclusive and exclusive prices exactly", () => {
    const inc = breakup("118", "inclusive", [{ component: "CGST", rate: 9 }, { component: "SGST", rate: 9 }]);
    expect(inc.taxableExc).toBe("100"); expect(inc.taxTotal).toBe("18"); expect(inc.components[0]!.amount).toBe("9");
    const exc = breakup("100", "exclusive", [{ component: "IGST", rate: 18 }]);
    expect(exc.priceInc).toBe("118");
    const zero = breakup("50", "inclusive", []);
    expect(zero.taxableExc).toBe("50"); expect(zero.taxTotal).toBe("0");
  });
});
