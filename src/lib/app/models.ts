// From dropped files to the parts the optimiser works on, each with what its geometry says about printing it.
import type { Part, PartAnalysis } from '../../types.ts';
import { parseStl } from '../mesh/stl.ts';
import { parse3mf } from '../mesh/threemf.ts';
import { bounds, normalise, type Box3 } from '../mesh/geometry.ts';
import { analysePart, bestFlatFace, layFlat } from '../mesh/analyse.ts';

/** One mesh of a model, in the coordinates of the file it came from, so pieces of one model line up when joined. */
export interface Piece {
  name: string;
  source: string;
  positions: Float32Array;
}

export interface Model {
  part: Part;
  /** The meshes it is made of: one, or several joined into one object (a body and its logo, say). */
  pieces: Piece[];
  /** The mesh as loaded (normalised), so "Lay flat" can be undone. */
  original: Float32Array;
  flat: boolean;
  analysis: PartAnalysis;
  /** Area of the largest face it could lie on, mm². */
  bestFace: number | null;
}

let next = 0;
const newId = () => `p${++next}`;

function concat(pieces: Piece[]): Float32Array {
  if (pieces.length === 1) return pieces[0].positions;
  const out = new Float32Array(pieces.reduce((s, p) => s + p.positions.length, 0));
  let o = 0;
  for (const p of pieces) {
    out.set(p.positions, o);
    o += p.positions.length;
  }
  return out;
}

function build(id: string, name: string, pieces: Piece[], quantity: number, flat: boolean, original = normalise(concat(pieces))): Model {
  const positions = flat ? normalise(layFlat(original)) : original;
  const b = bounds(positions);
  const counts = pieces.map((p) => p.positions.length / 9);
  const part: Part = {
    id,
    name,
    source: [...new Set(pieces.map((p) => p.source))].join(', '),
    positions,
    triangles: positions.length / 9,
    size: [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]],
    quantity,
    ...(pieces.length > 1 ? { pieces: pieces.map((p, i) => ({ name: p.name, triangles: counts[i] })) } : {}),
  };
  const analysis = analysePart(id, positions, 30, pieces.length > 1 ? counts : undefined);
  return { part, pieces, original, flat, analysis, bestFace: bestFlatFace(positions)?.area ?? null };
}

export function setFlat(model: Model, flat: boolean): Model {
  return build(model.part.id, model.part.name, model.pieces, model.part.quantity, flat, model.original);
}

export function setQuantity(model: Model, quantity: number): Model {
  return { ...model, part: { ...model.part, quantity } };
}

/** A name for several pieces: what their names start with, else the first one's. */
function commonName(names: string[]): string {
  let prefix = names[0];
  for (const n of names.slice(1)) while (!n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  prefix = prefix.replace(/[\s._-]+$/, '');
  return prefix.length >= 3 ? prefix : names[0];
}

/** Several models as one object of several pieces, lined up as in their files, with the first one's quantity. New ids: the layout worker caches meshes by id. */
export function joinModels(models: Model[]): Model {
  const pieces = models.flatMap((m) => m.pieces);
  return build(newId(), commonName(models.map((m) => m.part.name)), pieces, models[0].part.quantity, false);
}

/** A joined model back to one model per piece. */
export function splitModel(model: Model): Model[] {
  return model.pieces.map((p) => build(newId(), p.name, [p], model.part.quantity, false));
}

function rawBounds(model: Model): Box3 {
  return bounds(concat(model.pieces));
}

// Touching counts: a badge standing on a top face shares only that face's height.
const overlaps = (a: Box3, b: Box3) => [0, 1, 2].every((k) => a.min[k] <= b.max[k] + 0.01 && b.min[k] <= a.max[k] + 0.01);

/** Whether models loaded together look like pieces of one object: each one's box, in its file's coordinates,
 * overlaps the largest one's (a logo inlaid in a body does), and they are not all centred on the origin and the
 * bed, as parts exported one by one are. Only a hint: the user can join any models. */
export function looksJoinable(models: Model[]): boolean {
  if (models.length < 2 || models.some((m) => m.pieces.length > 1)) return false;
  const boxes = models.map(rawBounds);
  const size = (b: Box3) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
  const big = boxes.reduce((a, b) => (size(b) > size(a) ? b : a));
  // Parts exported one by one, each centred on its own origin and on the bed, overlap without belonging together.
  const apart = boxes.every((b) => Math.hypot((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2) < 1 && Math.abs(b.min[2]) < 0.01);
  return !apart && boxes.every((b) => b === big || overlaps(b, big));
}

const stem = (filename: string) => filename.replace(/\.(stl|3mf)$/i, '');

export async function loadFiles(files: File[]): Promise<{ models: Model[]; errors: string[] }> {
  const models: Model[] = [];
  const errors: string[] = [];
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (/\.stl$/i.test(file.name)) {
        const positions = parseStl(bytes);
        if (!positions.length) throw new Error('no triangles in it');
        models.push(build(newId(), stem(file.name), [{ name: stem(file.name), source: file.name, positions }], 1, false));
      } else if (/\.3mf$/i.test(file.name)) {
        const meshes = parse3mf(bytes);
        if (!meshes.length) throw new Error('no printable objects in it');
        meshes.forEach((m, i) => {
          const name = m.name || (meshes.length > 1 ? `${stem(file.name)} ${i + 1}` : stem(file.name));
          models.push(build(newId(), name, [{ name, source: file.name, positions: m.positions }], Math.max(1, m.count), false));
        });
      } else {
        throw new Error('not an STL or 3MF file');
      }
    } catch (err) {
      errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { models, errors };
}
