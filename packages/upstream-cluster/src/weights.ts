// Weight smoothing:
// - All weights zero -> 100 each
// - Average weight < 10 -> all weights * 100
export const smoothWeights = (weights: readonly number[]): number[] => {
  if (weights.length === 0) return [];
  if (weights.every(w => w === 0)) {
    return weights.map(() => 100);
  }
  const avg = weights.reduce((sum, w) => sum + w, 0) / weights.length;
  if (avg < 10) {
    return weights.map(w => w * 100);
  }
  return [...weights];
};

export const computeTrafficShares = (
  members: readonly { enabled: boolean; weight: number }[],
): number[] => {
  const enabledIndices = members
    .map((m, idx) => (m.enabled ? idx : -1))
    .filter(idx => idx !== -1);
  if (enabledIndices.length === 0) {
    return members.map(() => 0);
  }
  const enabledWeights = enabledIndices.map(idx => members[idx]!.weight);
  const effective = smoothWeights(enabledWeights);
  const total = effective.reduce((sum, w) => sum + w, 0);

  const shares = new Array<number>(members.length).fill(0);
  for (let i = 0; i < enabledIndices.length; i++) {
    const origIndex = enabledIndices[i]!;
    shares[origIndex] = total > 0 ? effective[i]! / total : 0;
  }
  return shares;
};
