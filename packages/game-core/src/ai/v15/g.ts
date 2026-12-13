import { publicThreats } from '../defense.js';
import { createAiObservation } from '../observation.js';
import type { AiObservation } from '../observation.js';
import type { yuque142Turns } from '../offense.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';

type Turns = ReturnType<typeof yuque142Turns>;

// Count unseen partners, not complete winning hands. A fourth copy can still complete a run.
function exposure(face: number, unseen: number[]) {
  const u = unseen[face]!;
  let score = 4 * u + (u * (u - 1)) / 2;
  if (face >= 27) return score;
  const suit = face - (face % 9);
  for (let start = Math.max(suit, face - 2); start <= Math.min(suit + 6, face); start++) {
    let pairs = 1;
    for (let i = start; i < start + 3; i++) if (i !== face) pairs *= unseen[i]!;
    score += pairs;
  }
  return score;
}
function compare(o: AiObservation, baseline: string, river: number[]) {
  const wall = o.wallCount - 20 + o.visibleFlowers;
  const anchor = o.legalDiscards.find((t) => t.id === baseline);
  if (!anchor) throw Error('Illegal G baseline');
  const faces = new Map<number, string>();
  for (const tile of o.legalDiscards) {
    const i = faceIndex(tile),
      id = faces.get(i);
    if (!id || tile.id < id) faces.set(i, tile.id);
  }
  if (wall < 0 || wall > 12 || faces.size > 12) return { chosen: baseline, reason: 'budget' };
  const evaluate = createHandEvaluator(o.melds),
    unseen = o.knownCounts.map((k) => 4 - k);
  function row(face: number, tileId: string) {
    const { shanten, improving } = evaluate(countFaces(o.hand.filter((t) => t.id !== tileId)));
    const effective = unseen.reduce((n, u, i) => n + (improving & (1 << i) ? u : 0), 0),
      risk = exposure(face, unseen);
    if (![shanten, effective, risk].every(Number.isFinite)) throw Error('Invalid G estimate');
    return { face, tileId, shanten, effective, exposure: risk };
  }
  const first = row(faceIndex(anchor), baseline);
  if (first.shanten <= 0) return { chosen: baseline, reason: 'ready', first };
  const rows = [...faces]
    .filter(([i]) => i !== first.face && river[i]! < 3)
    .map(([i, id]) => row(i, id));
  const best =
    rows
      .filter(
        (r) =>
          r.exposure < first.exposure &&
          2 * r.exposure <= first.exposure &&
          (wall < 4
            ? r.shanten <= first.shanten + 1
            : r.shanten === first.shanten && 5 * r.effective >= 4 * first.effective),
      )
      .sort(
        (a, b) =>
          a.exposure - b.exposure ||
          a.shanten - b.shanten ||
          b.effective - a.effective ||
          a.face - b.face,
      )[0] ?? first;
  return { chosen: best.tileId, reason: best === first ? 'retain' : 'exposure', wall, first, best };
}
export function extend(previous: Turns): Turns {
  return {
    reaction: previous.reaction,
    discard(...args) {
      const old = previous.discard(...args),
        [g, , debug, plan] = args,
        seat = g.currentPlayerIndex,
        me = g.players[seat]!,
        follow = g.specialDiscardTracking.followDiscard;
      if (
        plan ||
        old.fallback ||
        old.action.type !== 'DISCARD_TILE' ||
        g.ruleSetId !== 'nanjing-open' ||
        g.players.length !== 4 ||
        g.legacyThreeMouth ||
        g.selfDrawProvenance?.source !== 'wall-head' ||
        me.melds.length > 2 ||
        g.gangPackage.status === 'active' ||
        g.diHuDeclarations?.declarations.length ||
        g.specialDiscardTracking.windSequences[seat]!.winds.length >= 2 ||
        follow?.followerCount === 2 ||
        (follow && me.hand.some((t) => faceIndex(t) === faceIndex(follow.tileFace))) ||
        publicThreats(g, seat).length
      )
        return old;
      const baseline = old.action.tileId,
        result = compare(
          createAiObservation(g),
          baseline,
          countFaces(me.discardPile.map((d) => d.tile)),
        ),
        { chosen, reason } = result;
      return {
        ...old,
        action: { ...old.action, tileId: chosen },
        attack: { baseline, report: { chosen, reason } },
        analysis: debug ? { baseline, ...result } : undefined,
      };
    },
  };
}
