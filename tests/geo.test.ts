import { describe, expect, it } from "vitest";
import { mapsNavigateUrl, mapsViewUrl, nearestOf, parseLatLng } from "@/lib/geo";

describe("parseLatLng", () => {
  it("reads a plain pair", () => {
    expect(parseLatLng("10.0159, 76.3419")).toEqual({ lat: 10.0159, lng: 76.3419 });
    expect(parseLatLng("10.0159 76.3419")).toEqual({ lat: 10.0159, lng: 76.3419 });
    expect(parseLatLng("-33.86,151.2")).toEqual({ lat: -33.86, lng: 151.2 });
  });
  it("prefers the place's own point over the camera in a Google Maps link", () => {
    const url = "https://www.google.com/maps/place/Shop/@10.0100,76.3000,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d10.0159!4d76.3419";
    expect(parseLatLng(url)).toEqual({ lat: 10.0159, lng: 76.3419 });
  });
  it("reads query, @ and OpenStreetMap forms", () => {
    expect(parseLatLng("https://maps.google.com/?q=10.5,76.2")).toEqual({ lat: 10.5, lng: 76.2 });
    expect(parseLatLng("https://www.google.com/maps/@10.5,76.2,15z")).toEqual({ lat: 10.5, lng: 76.2 });
    expect(parseLatLng("https://www.openstreetmap.org/?mlat=10.5&mlon=76.2#map=17/10.5/76.2")).toEqual({ lat: 10.5, lng: 76.2 });
  });
  it("refuses what is not a point", () => {
    expect(parseLatLng("")).toBeNull();
    expect(parseLatLng("Kakkanad")).toBeNull();
    expect(parseLatLng("https://maps.app.goo.gl/abc123")).toBeNull();
    expect(parseLatLng("95, 200")).toBeNull();
  });
});

describe("maps links and nearest", () => {
  const p = { latitude: "10.0159000", longitude: "76.3419000" };
  it("builds view and navigate links", () => {
    expect(mapsViewUrl(p)).toBe("https://www.google.com/maps/search/?api=1&query=10.0159,76.3419");
    expect(mapsNavigateUrl(p)).toContain("destination=10.0159,76.3419");
  });
  it("finds the nearest located stop and skips unpinned ones", () => {
    const stops = [{ latitude: null, longitude: null }, { latitude: "10.1", longitude: "76.3" }, { latitude: "10.02", longitude: "76.34" }];
    expect(nearestOf({ lat: 10.0159, lng: 76.3419 }, stops)?.index).toBe(2);
    expect(nearestOf(null, stops)).toBeNull();
  });
});
