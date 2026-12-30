import { describe, expect, it } from "vitest";
import { FINISHES, materialFor, materialKey, toneOf } from "./materials";

const finish = (color: string, category: string, name = "") => materialFor(color, category, name).finish;

describe("toneOf", () => {
  it("sorts STEP colours into dark, grey, white and coloured", () => {
    expect(toneOf("#4b4b4b")).toBe("dark");
    expect(toneOf("#162660")).toBe("dark");
    expect(toneOf("#c6c1bc")).toBe("grey");
    expect(toneOf("#e5eaed")).toBe("grey");
    expect(toneOf("#ffffff")).toBe("white");
    expect(toneOf("#3266b2")).toBe("colour");
    expect(toneOf("#cad1ee")).toBe("colour");
  });
});

describe("materialFor", () => {
  it("makes beams and plates aluminium, anodized when coloured, keeping the hue", () => {
    expect(finish("#e5eaed", "L SHAPED BEAM")).toBe("aluminium");
    const blue = materialFor("#3266b2", "BEAM JOINER");
    expect(blue).toMatchObject({ finish: "anodized", color: "#3266b2" });
    expect(blue.metalness).toBeGreaterThanOrEqual(0.85);
    expect(blue.roughness).toBeGreaterThanOrEqual(0.3);
    expect(blue.roughness).toBeLessThanOrEqual(0.4);
    expect(finish("#ff0000", "C SHAPED BEAM")).toBe("anodized");
    expect(finish("#323232", "GEAR")).toBe("blackAnodized");
  });

  it("makes screws, nuts and shafts steel whatever their STEP colour, black oxide when dark", () => {
    const screw = materialFor("#cad1ee", "SCREW", "M4 Button Head Screw - 8mm");
    expect(screw.finish).toBe("steel");
    expect(screw.color).toBe(FINISHES.steel.color);
    expect(finish("#c6c1bc", "NUT", "M4 Hex Nut")).toBe("steel");
    expect(finish("#c6c1bc", "D SHAFT")).toBe("steel");
    expect(finish("#4b4b4b", "SCREW", "M3 Cylinder Head Screw")).toBe("blackOxide");
  });

  it("keeps plastic parts sold among the nuts plastic", () => {
    expect(finish("#4b4b4b", "NUT", "MATRIX Quick Connector - 5mm")).toBe("plastic");
    expect(finish("#dadada", "NUT", "MATRIX Quick Connector - 5mm")).toBe("plastic");
    // A nylon lock nut: the white insert is plastic, the grey body steel.
    expect(finish("#ffffff", "NUT", "M4 Hex Nut With Nylon Lock")).toBe("plastic");
    expect(finish("#c6c1bc", "NUT", "M4 Hex Nut With Nylon Lock")).toBe("steel");
    expect(finish("#e6ffff", "WASHER & SPACER", "M4 Nylon Washer")).toBe("plastic");
  });

  it("makes black tyres and belts rubber and the rest of a wheel plastic", () => {
    const tyre = materialFor("#162660", "WHEEL", "Wheel - 96mm - M3 Hole");
    expect(tyre.finish).toBe("rubber");
    expect(tyre.roughness).toBeGreaterThanOrEqual(0.85);
    expect(tyre.metalness).toBe(0);
    expect(finish("#cad1ee", "WHEEL", "Wheel - 96mm - M3 Hole")).toBe("plastic");
    expect(finish("#4b4b4b", "WHEEL", "6mm Plastic Mecanum Wheel - 100mm")).toBe("rubber");
    expect(finish("#323232", "SYNCHRONOUS WHEEL", "2GT Synchronous Belt - 172 x 6mm")).toBe("rubber");
  });

  it("makes electronics plastic and motor cans metal", () => {
    expect(materialFor("#5d95ff", "CONTROLLER")).toMatchObject({ finish: "plastic", metalness: 0, roughness: 0.45 });
    expect(finish("#008000", "SENSOR")).toBe("plastic");
    expect(finish("#9c9c9c", "MOTOR", "MATRIX 9V DC HS Motor")).toBe("steel");
    expect(finish("#3d68e6", "MOTOR", "MATRIX 9V DC HT Motor")).toBe("plastic");
  });

  it("guesses from the name when the part has no store category", () => {
    expect(finish("#cad1ee", "Not in store", "m3-10screw")).toBe("steel");
    expect(finish("#e5eaed", "Other", "L Shaped Beam - 3 Hole")).toBe("aluminium");
    expect(finish("#e5eaed", "Other", "IR Sensor")).toBe("plastic");
  });

  it("lifts pure black and caps white aluminium so surfaces keep their shape", () => {
    expect(materialFor("#000000", "WHEEL").color).toBe("#292929");
    expect(materialFor("#ffffff", "GEAR", "Metal Gear - 40 Tooth").color).toBe("#e6e6e6");
    expect(materialFor("#ffffff", "CONTROLLER").color).toBe("#ffffff");
  });

  it("accepts short and upper-case hex and gives equal parts equal keys", () => {
    expect(materialFor("#FFF", "CONTROLLER").color).toBe("#ffffff");
    expect(materialKey(materialFor("#cad1ee", "SCREW"))).toBe(materialKey(materialFor("#c6c1bc", "NUT")));
    expect(materialKey(materialFor("#cad1ee", "SCREW"))).not.toBe(materialKey(materialFor("#cad1ee", "L SHAPED BEAM")));
    expect(() => materialFor("blue", "SCREW")).toThrow();
  });
});
