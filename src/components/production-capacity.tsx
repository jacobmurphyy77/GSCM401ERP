import type { ProductionCapacity } from '@/src/lib/production-capacity';

export function ProductionCapacityIndicator({ capacity, error, refreshing }: { capacity: ProductionCapacity; error: string; refreshing: boolean }) {
  const { maxBuildable, requested, materials } = capacity;
  if (maxBuildable === null) return <section className="production-capacity is-unconfirmed" aria-label="Production capacity"><p className="eyebrow">BUILD READINESS</p><h3>Capacity not confirmed</h3><p role="status">{error || capacity.issue}</p></section>;
  const limiting = materials.filter(material => material.limiting), shortages = materials.filter(material => (material.missing ?? 0) > 0);
  return <section className={`production-capacity${capacity.canRelease ? ' is-ready' : ' is-short'}`} aria-label="Production capacity">
    <div className="production-capacity-heading"><div><p className="eyebrow">BUILD READINESS</p><h3>Can build <strong>{maxBuildable.toLocaleString()}</strong> {maxBuildable === 1 ? 'bike' : 'bikes'} now</h3></div><span>{refreshing ? 'Updating…' : 'From warehouse stock'}</span></div>
    <p className="production-capacity-limit"><strong>{limiting.length === 1 ? 'Limiting part' : 'Limiting parts'}:</strong> {limiting.map(part => part.name).join(', ')}.</p>
    {requested !== null ? <><div className="production-capacity-request"><span>{Math.min(maxBuildable, requested).toLocaleString()} of {requested.toLocaleString()} requested bikes ready</span><strong>{capacity.canRelease ? 'Ready to release' : `${(requested - maxBuildable).toLocaleString()} ${requested - maxBuildable === 1 ? 'bike' : 'bikes'} waiting on parts`}</strong></div><progress aria-label="Requested build covered by available parts" value={Math.min(maxBuildable, requested)} max={requested}/>
      {!!shortages.length && <ul className="production-shortages" aria-label="Parts missing for this build">{shortages.map(part => <li key={part.itemId}><strong>{part.name}</strong><span>Need {part.missing!.toLocaleString()} more{part.incoming > 0 ? ` · ${Math.min(part.incoming, part.missing!).toLocaleString()} on open POs` : ''}</span></li>)}</ul>}</> : <p role="status">Enter a positive whole quantity to check this build.</p>}
    <p className="production-capacity-note">Capacity = the smallest whole number of bikes supported by any BOM part. Available = on hand − reserved. Parts on purchase orders count after receiving.</p>
  </section>;
}
