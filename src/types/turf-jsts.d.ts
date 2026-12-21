declare module '@turf/jsts' {
  export interface JstsBufferParams {
    setEndCapStyle(style: number): void;
    setJoinStyle(style: number): void;
    setMitreLimit(limit: number): void;
    setQuadrantSegments(segments: number): void;
  }

  export class BufferOp {
    static CAP_ROUND: number;
    static CAP_FLAT: number;
    static CAP_SQUARE: number;
    _bufParams: JstsBufferParams;
    constructor(geom: any);
    setEndCapStyle(style: number): void;
    setQuadrantSegments(segments: number): void;
    getResultGeometry(distance: number): any;
    static bufferOp(geom: any, distance: number, quadrantSegments?: number, endCapStyle?: number): any;
  }

  export class GeoJSONReader {
    read(geojson: any): any;
  }

  export class GeoJSONWriter {
    write(geom: any): any;
  }

  const jstsDefault: {
    BufferOp: typeof BufferOp;
    GeoJSONReader: typeof GeoJSONReader;
    GeoJSONWriter: typeof GeoJSONWriter;
  };
  export default jstsDefault;
}
