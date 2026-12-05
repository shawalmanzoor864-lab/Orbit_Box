import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AngleFrame,
  BoundingBoxAspect,
  CapturedObject,
  CapturedObjectSummary,
  GeminiShapeAnalysis,
  RecipientReview,
  ShapeProfile,
} from './src/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(process.cwd(), '.data');
const FRAMES_DIR = path.join(DATA_DIR, 'frames');
const INDEX_FILE = path.join(DATA_DIR, 'objects.json');

function ensureStorageDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FRAMES_DIR)) fs.mkdirSync(FRAMES_DIR, { recursive: true });
}

const DEMO_OBJECTS: CapturedObjectSummary[] = [
  {
    id: 'demo-vase',
    title: 'Speckled Stoneware Pitcher',
    category: 'Home & Ceramics',
    summary:
      'Wheel-thrown terracotta base with satin cream speckle glaze and ergonomic pulled handle.',
    senderNote: 'Thinking of getting this pitcher for your dining table — check the height and glaze in your room!',
    thumbnailUrl: '/src/assets/images/demo_ceramic_vase_1796401556976.jpg',
    frameCount: 24,
    shapeProfile: 'lathe_vase',
    dimensionsCm: { width: 17, height: 22, depth: 15 },
    material: {
      dominantHex: '#E8E3D9',
      secondaryHex: '#C57D56',
      roughness: 0.45,
      metalness: 0.02,
      hasGlossCoat: true,
    },
    latheRadii: [0.34, 0.48, 0.56, 0.52, 0.36, 0.28, 0.3, 0.34],
    hasHandle: true,
    boxAspect: 'tall',
    createdAt: '2026-12-03T14:20:00.000Z',
    isDemo: true,
    reviews: [
      {
        id: 'rev-demo-1',
        authorName: 'Maya',
        status: 'approved',
        comment: 'Placed it on my oak table in AR — the terracotta base matches our chairs perfectly!',
        createdAt: '2026-12-03T16:10:00.000Z',
      },
    ],
  },
  {
    id: 'demo-sneaker',
    title: 'Sage Suede Runner 990',
    category: 'Footwear',
    summary:
      'Breathable cream mesh upper wrapped in brushed sage suede overlays over a sculpted EVA midsole.',
    senderNote: 'Found your size in sage green at the store — inspect the heel profile and suede tone in 360°.',
    thumbnailUrl: '/src/assets/images/demo_sneaker_shoe_1796401557501.jpg',
    frameCount: 24,
    shapeProfile: 'shoe',
    dimensionsCm: { width: 11, height: 12, depth: 29 },
    material: {
      dominantHex: '#84967E',
      secondaryHex: '#E9E3D5',
      roughness: 0.82,
      metalness: 0.0,
      hasGlossCoat: false,
    },
    latheRadii: [0.4, 0.45, 0.45, 0.42, 0.35, 0.3, 0.25, 0.2],
    hasHandle: false,
    boxAspect: 'wide',
    createdAt: '2026-12-03T11:05:00.000Z',
    isDemo: true,
    reviews: [],
  },
  {
    id: 'demo-lamp',
    title: 'Atelier Brass Dome Lamp',
    category: 'Lighting',
    summary:
      'Matte obsidian spun-aluminum dome shade balanced on a solid brushed brass column and rotary switch.',
    senderNote: 'Checking if this desk lamp fits your nightstand proportions before I buy it.',
    thumbnailUrl: '/src/assets/images/demo_desk_lamp_1796401558289.jpg',
    frameCount: 24,
    shapeProfile: 'lamp',
    dimensionsCm: { width: 24, height: 30, depth: 24 },
    material: {
      dominantHex: '#1D1F22',
      secondaryHex: '#C7A46B',
      roughness: 0.32,
      metalness: 0.78,
      hasGlossCoat: false,
    },
    latheRadii: [0.35, 0.14, 0.14, 0.14, 0.5, 0.48, 0.36, 0.12],
    hasHandle: false,
    boxAspect: 'cube',
    createdAt: '2026-12-02T19:40:00.000Z',
    isDemo: true,
    reviews: [],
  },
];

function readIndex(): CapturedObjectSummary[] {
  ensureStorageDirs();
  if (!fs.existsSync(INDEX_FILE)) {
    fs.writeFileSync(INDEX_FILE, JSON.stringify(DEMO_OBJECTS, null, 2));
    return [...DEMO_OBJECTS];
  }
  try {
    const raw = fs.readFileSync(INDEX_FILE, 'utf8');
    const parsed = JSON.parse(raw) as CapturedObjectSummary[];
    // Ensure demo items remain accessible if index was partially cleared
    const existingIds = new Set(parsed.map((o) => o.id));
    const merged = [...parsed];
    for (const demo of DEMO_OBJECTS) {
      if (!existingIds.has(demo.id)) merged.push(demo);
    }
    return merged;
  } catch {
    return [...DEMO_OBJECTS];
  }
}

function writeIndex(items: CapturedObjectSummary[]) {
  ensureStorageDirs();
  fs.writeFileSync(INDEX_FILE, JSON.stringify(items, null, 2));
}

function readFrames(id: string): AngleFrame[] {
  ensureStorageDirs();
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  const filePath = path.join(FRAMES_DIR, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return [];
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as AngleFrame[];
  } catch {
    return [];
  }
}

function writeFrames(id: string, frames: AngleFrame[]) {
  ensureStorageDirs();
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  const filePath = path.join(FRAMES_DIR, `${safeId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(frames));
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractInlineImagePart(dataUrl: string) {
  const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    throw new Error('Invalid frame image data URL.');
  }
  return {
    inlineData: {
      mimeType: match[1],
      data: match[2],
    },
  };
}

const VALID_SHAPES: ShapeProfile[] = [
  'lathe_vase',
  'lamp',
  'shoe',
  'box',
  'cylinder',
  'mug',
  'bottle',
  'bag',
  'rounded_product',
];

async function analyzeFramesWithGemini(
  frames: AngleFrame[],
  userTitle?: string
): Promise<GeminiShapeAnalysis> {
  const ai = getAiClient();

  // Sample up to 6 evenly spaced frames across 360 degrees
  const sampleCount = Math.min(6, frames.length);
  const sampled: AngleFrame[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const idx = Math.floor((i * frames.length) / sampleCount);
    sampled.push(frames[idx]);
  }

  const imageParts = sampled.map((f) => extractInlineImagePart(f.dataUrl));
  const angleList = sampled.map((f) => `${Math.round(f.angleDeg)}°`).join(', ');

  const promptText = [
    `Analyze these ${sampled.length} multi-angle photos captured at ${angleList} around a single physical product inside a bounding box.`,
    userTitle ? `User provided label hint: "${userTitle}".` : '',
    `Infer its physical 3D shape profile, realistic dimensions in centimeters (width, height, depth), dominant and secondary hex surface colors, background surface hex color (bgHex, e.g. table/floor behind the object), tight normalized object bounding box [minX, minY, maxX, maxY] (0..1) in the frame, PBR material roughness (0.08 to 0.95) and metalness (0.0 to 1.0), whether it has a gloss clearcoat or handle, and 8 normalized radial profile samples (0.05 to 0.6) from bottom to top for 3D lathe reconstruction.`,
    `Choose shapeProfile strictly from: ${VALID_SHAPES.join(', ')}.`,
  ]
    .filter(Boolean)
    .join(' ');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: {
      parts: [...imageParts, { text: promptText }],
    },
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Concise product title (2-5 words).' },
          category: { type: Type.STRING, description: 'Product category (1-3 words).' },
          summary: {
            type: Type.STRING,
            description: 'One-sentence description of the object finish and geometry.',
          },
          shapeProfile: {
            type: Type.STRING,
            description: `One of: ${VALID_SHAPES.join(', ')}`,
          },
          dimensionsCm: {
            type: Type.OBJECT,
            properties: {
              width: { type: Type.NUMBER },
              height: { type: Type.NUMBER },
              depth: { type: Type.NUMBER },
            },
            required: ['width', 'height', 'depth'],
          },
          material: {
            type: Type.OBJECT,
            properties: {
              dominantHex: { type: Type.STRING },
              secondaryHex: { type: Type.STRING },
              roughness: { type: Type.NUMBER },
              metalness: { type: Type.NUMBER },
              hasGlossCoat: { type: Type.BOOLEAN },
            },
            required: ['dominantHex', 'secondaryHex', 'roughness', 'metalness', 'hasGlossCoat'],
          },
          latheRadii: {
            type: Type.ARRAY,
            items: { type: Type.NUMBER },
            description: '8 normalized radius samples from bottom (y=0) to top (y=1).',
          },
          hasHandle: { type: Type.BOOLEAN },
          bgHex: {
            type: Type.STRING,
            description: 'Dominant background/table surface hex color behind the object.',
          },
          tightBounds: {
            type: Type.ARRAY,
            items: { type: Type.NUMBER },
            description: 'Tight normalized [minX, minY, maxX, maxY] (0..1) of the object.',
          },
        },
        required: [
          'title',
          'category',
          'summary',
          'shapeProfile',
          'dimensionsCm',
          'material',
          'latheRadii',
          'hasHandle',
        ],
      },
    },
  });

  const text = response.text?.trim();
  if (!text) {
    throw new Error('Gemini returned an empty 3D analysis response.');
  }

  const parsed = JSON.parse(text) as GeminiShapeAnalysis;
  const shapeProfile: ShapeProfile = VALID_SHAPES.includes(parsed.shapeProfile)
    ? parsed.shapeProfile
    : 'rounded_product';

  const clampNum = (n: number, min: number, max: number, fallback: number) =>
    Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;

  const radii =
    Array.isArray(parsed.latheRadii) && parsed.latheRadii.length >= 4
      ? parsed.latheRadii.slice(0, 8).map((r) => clampNum(Number(r), 0.06, 0.65, 0.35))
      : [0.32, 0.42, 0.45, 0.45, 0.42, 0.38, 0.35, 0.32];

  while (radii.length < 8) {
    radii.push(radii[radii.length - 1] ?? 0.35);
  }

  const isHex = (v: string) => /^#[0-9A-Fa-f]{6}$/.test(v);

  return {
    title: (userTitle?.trim() || parsed.title || 'Captured Object').slice(0, 72),
    category: (parsed.category || 'Captured Object').slice(0, 40),
    summary: (parsed.summary || '360-degree multi-angle spatial capture.').slice(0, 220),
    shapeProfile,
    dimensionsCm: {
      width: Math.round(clampNum(parsed.dimensionsCm?.width, 3, 250, 18) * 10) / 10,
      height: Math.round(clampNum(parsed.dimensionsCm?.height, 3, 250, 22) * 10) / 10,
      depth: Math.round(clampNum(parsed.dimensionsCm?.depth, 3, 250, 18) * 10) / 10,
    },
    material: {
      dominantHex: isHex(parsed.material?.dominantHex) ? parsed.material.dominantHex : '#D6D3CD',
      secondaryHex: isHex(parsed.material?.secondaryHex) ? parsed.material.secondaryHex : '#5E646C',
      roughness: clampNum(parsed.material?.roughness, 0.05, 0.98, 0.55),
      metalness: clampNum(parsed.material?.metalness, 0, 1, 0.08),
      hasGlossCoat: Boolean(parsed.material?.hasGlossCoat),
    },
    latheRadii: radii,
    hasHandle: Boolean(parsed.hasHandle),
    bgHex: parsed.bgHex && isHex(parsed.bgHex) ? parsed.bgHex : undefined,
    tightBounds:
      Array.isArray(parsed.tightBounds) && parsed.tightBounds.length === 4
        ? [
            clampNum(Number(parsed.tightBounds[0]), 0, 0.45, 0.1),
            clampNum(Number(parsed.tightBounds[1]), 0, 0.45, 0.08),
            clampNum(Number(parsed.tightBounds[2]), 0.55, 1, 0.9),
            clampNum(Number(parsed.tightBounds[3]), 0.55, 1, 0.92),
          ]
        : undefined,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/config', (req, res) => {
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.get('host');
    const inferredOrigin = host ? `${protocol}://${host}` : '';
    const appUrl =
      process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
        ? process.env.APP_URL.replace(/\/$/, '')
        : inferredOrigin;
    res.json({ appUrl });
  });

  app.get('/api/objects', (_req, res) => {
    const items = readIndex();
    res.json({ objects: items });
  });

  app.get('/api/objects/:id', (req, res) => {
    const items = readIndex();
    const found = items.find((item) => item.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Object not found.' });
      return;
    }
    const frames = readFrames(found.id);
    const fullObject: CapturedObject = {
      ...found,
      frames,
    };
    res.json({ object: fullObject });
  });

  app.post('/api/objects', async (req, res) => {
    try {
      const {
        title,
        senderNote,
        boxAspect = 'cube',
        frames,
        maskSensitivity = 0.48,
        bgFrameUrl,
        useAiAnalysis = true,
        manualSpec,
      } = req.body as {
        title?: string;
        senderNote?: string;
        boxAspect?: BoundingBoxAspect;
        frames?: AngleFrame[];
        maskSensitivity?: number;
        bgFrameUrl?: string;
        useAiAnalysis?: boolean;
        manualSpec?: {
          shapeProfile?: ShapeProfile;
          widthCm?: number;
          heightCm?: number;
          depthCm?: number;
          dominantHex?: string;
        };
      };

      if (!Array.isArray(frames) || frames.length < 1) {
        res.status(400).json({ error: 'At least one captured angle frame is required.' });
        return;
      }

      const sanitizedFrames = frames
        .slice(0, 36)
        .filter((f) => typeof f?.dataUrl === 'string' && f.dataUrl.startsWith('data:image/'))
        .map((f, idx, arr) => ({
          angleDeg:
            typeof f.angleDeg === 'number' && Number.isFinite(f.angleDeg)
              ? ((f.angleDeg % 360) + 360) % 360
              : Math.round((idx / arr.length) * 360),
          dataUrl: f.dataUrl,
        }))
        .sort((a, b) => a.angleDeg - b.angleDeg);

      if (sanitizedFrames.length === 0) {
        res.status(400).json({ error: 'No valid image frames were provided.' });
        return;
      }

      let analysis: GeminiShapeAnalysis;
      if (useAiAnalysis) {
        analysis = await analyzeFramesWithGemini(sanitizedFrames, title);
      } else {
        const shapeProfile: ShapeProfile = VALID_SHAPES.includes(
          manualSpec?.shapeProfile as ShapeProfile
        )
          ? (manualSpec!.shapeProfile as ShapeProfile)
          : 'rounded_product';
        analysis = {
          title: (title?.trim() || 'Captured Object').slice(0, 72),
          category: 'Captured Object',
          summary: '360-degree multi-angle spatial capture with manual dimensions.',
          shapeProfile,
          dimensionsCm: {
            width: Math.max(4, Math.min(250, Number(manualSpec?.widthCm) || 18)),
            height: Math.max(4, Math.min(250, Number(manualSpec?.heightCm) || 20)),
            depth: Math.max(4, Math.min(250, Number(manualSpec?.depthCm) || 18)),
          },
          material: {
            dominantHex: manualSpec?.dominantHex || '#D6D3CD',
            secondaryHex: '#4B5563',
            roughness: 0.55,
            metalness: 0.05,
            hasGlossCoat: false,
          },
          latheRadii: [0.34, 0.42, 0.46, 0.46, 0.42, 0.38, 0.34, 0.3],
          hasHandle: false,
        };
      }

      const id = `obj-${crypto.randomBytes(4).toString('hex')}`;
      const newSummary: CapturedObjectSummary = {
        id,
        title: analysis.title,
        category: analysis.category,
        summary: analysis.summary,
        senderNote: (senderNote || '').trim().slice(0, 240),
        thumbnailUrl: sanitizedFrames[0].dataUrl,
        frameCount: sanitizedFrames.length,
        shapeProfile: analysis.shapeProfile,
        dimensionsCm: analysis.dimensionsCm,
        material: analysis.material,
        latheRadii: analysis.latheRadii,
        hasHandle: analysis.hasHandle,
        boxAspect,
        maskSensitivity: Math.min(0.9, Math.max(0.1, Number(maskSensitivity) || 0.48)),
        bgFrameUrl:
          typeof bgFrameUrl === 'string' && bgFrameUrl.startsWith('data:image/')
            ? bgFrameUrl
            : undefined,
        bgHex: analysis.bgHex,
        tightBounds: analysis.tightBounds,
        createdAt: new Date().toISOString(),
        isDemo: false,
        reviews: [],
      };

      writeFrames(id, sanitizedFrames);
      const items = readIndex();
      items.unshift(newSummary);
      writeIndex(items);

      const fullObject: CapturedObject = {
        ...newSummary,
        frames: sanitizedFrames,
      };
      res.status(201).json({ object: fullObject });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to reconstruct 3D object.';
      console.error('POST /api/objects failed:', error);
      res.status(500).json({ error: message, code: 'AI_ANALYSIS_ERROR' });
    }
  });

  app.patch('/api/objects/:id', (req, res) => {
    const { maskSensitivity } = req.body as { maskSensitivity?: number };
    const items = readIndex();
    const index = items.findIndex((item) => item.id === req.params.id);
    if (index === -1) {
      res.status(404).json({ error: 'Object not found.' });
      return;
    }
    if (typeof maskSensitivity === 'number' && Number.isFinite(maskSensitivity)) {
      items[index].maskSensitivity = Math.min(0.9, Math.max(0.1, maskSensitivity));
    }
    writeIndex(items);
    res.json({ object: items[index] });
  });

  app.post('/api/objects/:id/review', (req, res) => {
    const { authorName, status, comment } = req.body as {
      authorName?: string;
      status?: 'approved' | 'question';
      comment?: string;
    };

    if (!comment || !comment.trim()) {
      res.status(400).json({ error: 'Please include a short note.' });
      return;
    }

    const items = readIndex();
    const index = items.findIndex((item) => item.id === req.params.id);
    if (index === -1) {
      res.status(404).json({ error: 'Object not found.' });
      return;
    }

    const review: RecipientReview = {
      id: `rev-${crypto.randomBytes(3).toString('hex')}`,
      authorName: (authorName || 'Recipient').trim().slice(0, 40) || 'Recipient',
      status: status === 'question' ? 'question' : 'approved',
      comment: comment.trim().slice(0, 300),
      createdAt: new Date().toISOString(),
    };

    items[index].reviews = [review, ...(items[index].reviews || [])];
    writeIndex(items);
    res.status(201).json({ review, reviews: items[index].reviews });
  });

  app.delete('/api/objects/:id', (req, res) => {
    const items = readIndex();
    const target = items.find((item) => item.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Object not found.' });
      return;
    }
    if (target.isDemo) {
      res.status(400).json({ error: 'Built-in showcase objects cannot be deleted.' });
      return;
    }
    const next = items.filter((item) => item.id !== req.params.id);
    writeIndex(next);
    const safeId = req.params.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const frameFile = path.join(FRAMES_DIR, `${safeId}.json`);
    if (fs.existsSync(frameFile)) fs.unlinkSync(frameFile);
    res.json({ deleted: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OrbitBox server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start OrbitBox server:', err);
  process.exit(1);
});
