export type ShapeProfile =
  | 'lathe_vase'
  | 'lamp'
  | 'shoe'
  | 'box'
  | 'cylinder'
  | 'mug'
  | 'bottle'
  | 'bag'
  | 'rounded_product';

export type BoundingBoxAspect = 'cube' | 'tall' | 'wide' | 'flat';

export interface AngleFrame {
  angleDeg: number;
  dataUrl: string;
}

export interface ObjectDimensionsCm {
  width: number;
  height: number;
  depth: number;
}

export interface ObjectMaterialSpec {
  dominantHex: string;
  secondaryHex: string;
  roughness: number;
  metalness: number;
  hasGlossCoat: boolean;
}

export interface GeminiShapeAnalysis {
  title: string;
  category: string;
  summary: string;
  shapeProfile: ShapeProfile;
  dimensionsCm: ObjectDimensionsCm;
  material: ObjectMaterialSpec;
  /** 8 normalized radial points from bottom (y=0) to top (y=1) for lathe silhouettes */
  latheRadii: number[];
  hasHandle: boolean;
  bgHex?: string;
  tightBounds?: [number, number, number, number];
}

export interface RecipientReview {
  id: string;
  authorName: string;
  status: 'approved' | 'question';
  comment: string;
  createdAt: string;
}

export interface CapturedObjectSummary {
  id: string;
  title: string;
  category: string;
  summary: string;
  senderNote: string;
  thumbnailUrl: string;
  frameCount: number;
  shapeProfile: ShapeProfile;
  dimensionsCm: ObjectDimensionsCm;
  material: ObjectMaterialSpec;
  latheRadii: number[];
  hasHandle: boolean;
  boxAspect: BoundingBoxAspect;
  maskSensitivity?: number;
  bgFrameUrl?: string;
  bgHex?: string;
  tightBounds?: [number, number, number, number];
  createdAt: string;
  isDemo?: boolean;
  reviews: RecipientReview[];
}

export interface CapturedObject extends CapturedObjectSummary {
  frames: AngleFrame[];
}
