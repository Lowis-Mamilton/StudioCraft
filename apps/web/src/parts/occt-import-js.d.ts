// Minimal types for occt-import-js (OpenCascade compiled to WASM), covering
// what the part converter uses.
declare module "occt-import-js" {
  export type Rgb = [number, number, number];

  export interface OcctBrepFace {
    /** First and last triangle index (inclusive) of this B-rep face. */
    first: number;
    last: number;
    color: Rgb | null;
  }

  export interface OcctMesh {
    name: string;
    color?: Rgb;
    brep_faces: OcctBrepFace[];
    attributes: {
      position: { array: ArrayLike<number> };
      normal?: { array: ArrayLike<number> };
    };
    index: { array: ArrayLike<number> };
  }

  export interface OcctNode {
    name: string;
    meshes: number[];
    children: OcctNode[];
  }

  export interface OcctResult {
    success: boolean;
    root: OcctNode;
    meshes: OcctMesh[];
  }

  export interface OcctReadParams {
    linearUnit?: "millimeter" | "centimeter" | "meter" | "inch" | "foot";
    linearDeflectionType?: "bounding_box_ratio" | "absolute_value";
    linearDeflection?: number;
    angularDeflection?: number;
  }

  export interface Occt {
    ReadStepFile(content: Uint8Array, params: OcctReadParams | null): OcctResult;
  }

  export default function occtimportjs(options?: { locateFile?: (path: string) => string; wasmBinary?: ArrayBuffer | Uint8Array }): Promise<Occt>;
}
