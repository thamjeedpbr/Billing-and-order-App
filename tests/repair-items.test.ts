import { describe, expect, it } from "vitest";
import { cleanDetails, cleanItemTypes, defaultItemTypes, DEFAULT_ITEM_TYPES, fieldsText, itemFacts, itemTypeOf, parseFields } from "@/lib/services/repair-items";
import { chipsFor, repairSettings } from "@/lib/services/repair-settings";

describe("repair item types", () => {
  it("a shop that saved nothing gets phones first, and vehicles and appliances too", () => {
    const rs = repairSettings(null);
    expect(rs.itemTypes[0]!.key).toBe("phone");
    expect(rs.itemTypes.filter((t) => t.on).map((t) => t.key)).toEqual(expect.arrayContaining(["vehicle", "two_wheeler", "appliance", "tool", "other"]));
    expect(chipsFor(rs, "phone").type.lock).toBe(true);
    const car = chipsFor(rs, "vehicle");
    expect(car.type).toMatchObject({ idLabel: "Registration no.", id2Label: "Chassis no. (VIN)", lock: false });
    expect(car.problems).toContain("Brakes");
    expect(car.accessories).not.toContain("SIM tray");
  });
  it("keeps what the shop had: hidden and added device types, old per-type chips", () => {
    const rs = repairSettings({ used_devices: { deviceTypes: [{ key: "console", label: "Console", hidden: true }, { key: "drone", label: "Drone", icon: "🚁", idLabel: "Serial" }] }, repair: { typeChips: { laptop: { problems: ["Keyboard"] } } } });
    expect(rs.itemTypes.find((t) => t.key === "console")!.on).toBe(false);
    expect(rs.itemTypes.find((t) => t.key === "drone")).toMatchObject({ on: true, label: "Drone" });
    expect(rs.itemTypes.at(-1)!.key).toBe("other");
    expect(chipsFor(rs, "laptop").problems).toEqual(["Keyboard"]);
  });
  it("saved types win, are cleaned, and one always stays on", () => {
    expect(cleanItemTypes([])).toBeNull();
    const t = cleanItemTypes([{ label: "Water pump", on: false, fields: [{ label: "Power", kind: "number", unit: "HP" }, { label: "Power" }, { label: "" }] }, null, { key: "water_pump" }])!;
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ key: "water_pump", on: true, fields: [{ key: "power", kind: "number", unit: "HP" }] });
  });
  it("an unknown type falls back to the built-in one, then Other", () => {
    const only = DEFAULT_ITEM_TYPES.filter((t) => t.key === "vehicle" || t.key === "other");
    expect(itemTypeOf(only, "phone").key).toBe("phone");
    expect(itemTypeOf(only, "spaceship").key).toBe("other");
    expect(defaultItemTypes(undefined, {})).toHaveLength(DEFAULT_ITEM_TYPES.length);
  });
  it("details: only the type's fields, numbers checked, shown with labels and units", () => {
    const car = itemTypeOf(DEFAULT_ITEM_TYPES, "vehicle");
    const d = cleanDetails(car, { kilometres: "45,210", fuel_level: "½", engine_no: " K12M ", pin: "1234", fuel: "" });
    expect(d).toEqual({ kilometres: "45210", fuel_level: "½", engine_no: "K12M" });
    expect(cleanDetails(car, { kilometres: "many" })).toEqual({});
    expect(itemFacts(car, { imei: "KL07AB1234", imei2: null, itemDetails: { ...d, old_field: "x" } })).toEqual([
      { label: "Registration no.", value: "KL07AB1234", code: true }, { label: "Kilometres", value: "45,210 km", code: false },
      { label: "Fuel level", value: "½", code: false }, { label: "Engine no.", value: "K12M", code: false }, { label: "Old field", value: "x", code: false }]);
  });
  it("fields read and write as plain lines, keeping their keys", () => {
    const f = itemTypeOf(DEFAULT_ITEM_TYPES, "vehicle").fields;
    expect(parseFields(fieldsText(f), f)).toEqual(f);
    expect(parseFields("Frame size: S, M, L\nGears (no.)\nNotes")).toEqual([{ key: "frame_size", label: "Frame size", kind: "pick", choices: ["S", "M", "L"] }, { key: "gears", label: "Gears", kind: "number", unit: "no." }, { key: "notes", label: "Notes", kind: "text" }]);
  });
});
