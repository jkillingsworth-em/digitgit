import { DEFAULT_BIN, locationCode, splitBinCode, suggestedLocationName } from './sageImport.ts';

interface LocationLike { id: string; name: string; subLocations?: string[] }
interface StockLike { locationId: string; subLocationDetail?: string; source?: string }

/**
 * The barcode for a bin, written the way Sage writes it so Sage's own labels scan too:
 *   Warehouse J / ROW-R → J-ROW-R,  B / DEFAULT → B-DEFAULT,
 *   B / B7-SH-A → B7-SH-A (an area or room code already names its building).
 */
export function binBarcode(locationName: string, bin?: string): string {
  const name = (bin || '').trim().toUpperCase() || DEFAULT_BIN;
  const { prefix } = splitBinCode(name);
  const ownArea = /\d/.test(prefix) && suggestedLocationName(prefix) === locationName.trim().toUpperCase();
  return ownArea ? name : `${locationCode(locationName).toUpperCase()}-${name}`;
}

export interface KnownBin { locationId: string; locationName: string; bin: string; barcode: string }

/** Every bin the app knows: each location's saved bins, bins in use on stock, and DEFAULT. */
export function knownBins(locations: LocationLike[], stock: StockLike[]): KnownBin[] {
  const out = new Map<string, KnownBin>();
  locations.forEach(loc => {
    const bins = new Set<string>([DEFAULT_BIN, ...(loc.subLocations || [])]);
    stock.forEach(s => { if (s.locationId === loc.id && s.source !== 'PO' && s.subLocationDetail?.trim()) bins.add(s.subLocationDetail); });
    bins.forEach(raw => {
      const bin = raw.trim().toUpperCase();
      if (!bin) return;
      const barcode = binBarcode(loc.name, bin);
      if (!out.has(barcode)) out.set(barcode, { locationId: loc.id, locationName: loc.name, bin, barcode });
    });
  });
  return Array.from(out.values()).sort((a, b) => a.barcode.localeCompare(b.barcode, undefined, { numeric: true }));
}

/** Resolves a scanned bin barcode (spaces around dashes and letter case don't matter). */
export function findBin(scanned: string, bins: KnownBin[]): KnownBin | undefined {
  const clean = scanned.trim().toUpperCase().replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ');
  return bins.find(b => b.barcode === clean);
}
