// Parts joined from several files (a body and its logo for a second colour): loading, joining, splitting, what
// the analysis makes of the faces where pieces meet, and how the 3MF export writes them.
import { describe, expect, it } from 'vitest';
import { joinModels, loadFiles, looksJoinable, splitModel } from './models.ts';
import { writeBinaryStl } from '../mesh/stl.ts';
import { bounds } from '../mesh/geometry.ts';
import { analysePart } from '../mesh/analyse.ts';
import { parse3mf } from '../mesh/threemf.ts';
import { plateTo3mf } from '../export/threemf-writer.ts';
import { box, joined } from '../test-meshes.ts';

const moved = (soup: Float32Array, dx: number, dy: number, dz: number) => soup.map((v, i) => v + [dx, dy, dz][i % 3]);
const stl = (name: string, soup: Float32Array) => new File([writeBinaryStl(soup) as BlobPart], name);

// A 40 x 20 x 10 body on the bed with a 10 x 10 x 4 badge standing on its top, both in one file's coordinates.
const body = moved(box(40, 20, 10), 50, 30, 0);
const badge = moved(box(10, 10, 4), 50, 30, 10);

describe('joined parts', () => {
  it('suggests joining files that line up, and joins them as one object of two pieces', async () => {
    const { models } = await loadFiles([stl('stand-body.stl', body), stl('stand-logo.stl', badge)]);
    expect(models).toHaveLength(2);
    expect(looksJoinable(models)).toBe(true);
    const one = joinModels(models);
    expect(one.part.name).toBe('stand');
    expect(one.part.pieces).toEqual([
      { name: 'stand-body', triangles: 12 },
      { name: 'stand-logo', triangles: 12 },
    ]);
    expect(one.part.triangles).toBe(24);
    expect(one.part.size[0]).toBeCloseTo(40, 4);
    expect(one.part.size[2]).toBeCloseTo(14, 4);
    expect(new Set([one.part.id, ...models.map((m) => m.part.id)]).size).toBe(3); // a new id
    const back = splitModel(one);
    expect(back.map((m) => m.part.name)).toEqual(['stand-body', 'stand-logo']);
    expect(back[1].part.size[2]).toBeCloseTo(4, 4);
    expect(back.every((m) => !m.part.pieces)).toBe(true);
  });

  it('does not suggest joining parts exported one by one at the origin', async () => {
    const { models } = await loadFiles([stl('a.stl', box(40, 20, 10)), stl('b.stl', box(10, 10, 4))]);
    expect(looksJoinable(models)).toBe(false);
  });

  it('does not suggest joining files that do not overlap', async () => {
    const { models } = await loadFiles([stl('a.stl', body), stl('b.stl', moved(box(10, 10, 4), 120, 30, 0))]);
    expect(looksJoinable(models)).toBe(false);
  });

  it('does not count a piece resting on another as an overhang', () => {
    const soup = joined(body, badge);
    // As one mesh the badge's underside hangs 10 mm up; as a piece it sits on the body.
    expect(analysePart('x', soup).overhangArea).toBeCloseTo(100, 3);
    expect(analysePart('x', soup, 30, [12, 12]).overhangArea).toBeCloseTo(0, 6);
    // A piece that really overhangs still counts.
    const ledge = moved(box(10, 10, 4), 75, 30, 6); // sticks out past the body's +X end, 6 mm up
    expect(analysePart('x', joined(body, ledge), 30, [12, 12]).overhangArea).toBeGreaterThan(40);
  });

  it('exports a joined part as one object whose components are its pieces', async () => {
    const { models } = await loadFiles([stl('stand-body.stl', body), stl('stand-logo.stl', badge)]);
    const part = joinModels(models).part;
    const layout = {
      kits: 2,
      placements: [
        { partId: part.id, kit: 0, angle: 0, x: 60, y: 60 },
        { partId: part.id, kit: 1, angle: 0, x: 60, y: 120 },
      ],
      strategy: 'centre' as const,
      spacing: 1,
      meanOffset: 0,
      clusterArea: 0,
    };
    const file = plateTo3mf(layout, [part], 'joined');
    const { unzipSync, strFromU8 } = await import('fflate');
    const xml = strFromU8(unzipSync(file)['3D/3dmodel.model']);
    expect(xml.match(/<object /g)).toHaveLength(3);
    expect(xml).toContain('name="stand-body"');
    expect(xml).toContain('name="stand-logo"');
    expect(xml.match(/<component objectid="\d+"\/>/g)).toHaveLength(2);
    expect(xml.match(/<item objectid="3"/g)).toHaveLength(2);
    // The reader flattens components back into one mesh per object.
    const meshes = parse3mf(file);
    expect(meshes).toHaveLength(1);
    expect(meshes[0].positions.length / 9).toBe(24);
    const b = bounds(meshes[0].positions);
    expect(b.max[2]).toBeCloseTo(14, 4);
    expect(b.min[0]).toBeCloseTo(40, 4);
  });
});
