// A cluster member is an upstream of its own, and every surface that names one
// (request records, usage, performance) shows it as "Cluster › Member". The
// backend attaches the cluster to each upstream it reports, so the label never
// depends on the cluster row itself being visible to the viewer.
export interface ClusterRef {
  readonly id: string;
  readonly name: string;
}

export const upstreamLabel = (upstream: { readonly name: string; readonly cluster?: ClusterRef | null }): string =>
  upstream.cluster ? `${upstream.cluster.name} › ${upstream.name}` : upstream.name;

// The hover title adds the kind and id to the label.
export const upstreamTitle = (upstream: {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly cluster?: ClusterRef | null;
}): string => upstream.cluster
  ? `${upstream.kind}, ${upstream.id}, ${upstreamLabel(upstream)}`
  : `${upstream.kind}, ${upstream.id}`;
