export type LngLat = [number, number];
export type Ring = LngLat[];
export type Polygon = Ring[];
export type MultiPolygon = Polygon[];

export type Level = 0 | 1 | 2 | 3;

export interface Bounds {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface Feature {
  code: string;
  name: string;
  level: Level;
  parent: string | null;
  center: LngLat;
  area: number;
  bounds: Bounds;
  /** 预先投影好的 Web Mercator 世界坐标路径（BASE 单位）。 */
  path: string;
  villageCount?: number;
}

export interface Village {
  name: string;
  town: string;
  lon: number;
  lat: number;
}

export interface TownBundle {
  towns: Feature[];
  villages: Village[];
}

export interface CatalogNode {
  code: string;
  name: string;
  level: Level;
  parent: string | null;
  center: LngLat;
}

export type RawFeatureTuple = [
  string,
  string,
  string | null,
  number,
  number,
  number,
  MultiPolygon,
];
