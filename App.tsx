import React, { useState, useCallback, useEffect, Suspense, lazy, useMemo, useRef } from 'react';
import { db, auth } from './firebase';
import {
  collection,
  query,
  where,
  writeBatch,
  runTransaction,
  getDocs,
  getDoc,
  doc,
  setDoc,
  deleteDoc,
  arrayUnion,
  arrayRemove,
  updateDoc,
  onSnapshot,
  deleteField,
} from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import { InventoryItem, Location, PurchaseOrderRecord, Stock, ReportDataItem, PrintableLabel, CycleCountSession, SageImportSettings } from './types';
import { DEFAULT_BIN, binLabel, locationCode, planNewParts, type SageImportPlan } from './utils/sageImport';
import { findBin, knownBins } from './utils/binCodes';
import { recordActivity } from './utils/recordActivity';
import { planCountUndo, stockBefore } from './utils/countUndo';
import { sheetCategoryLabel, sheetIdFor, sheetIdPrefix, type CountSheet } from './utils/countSheets';
import { describeItemChanges, describeStockChanges, type AdminActivityLine } from './utils/adminLog';
import type { LocationSwitchPlan } from './utils/locationSwitch';
import { useInventoryData } from './hooks/useInventoryData';
import { assertCountUnchanged } from './utils/cycleCountValidation';
import { createInventoryCsv } from './utils/inventoryCsv';
import { renamedStock } from './utils/renamedStock';
import { transferStock } from './utils/transferStock';
import { saveItemEdit } from './utils/saveItemEdit';
import { DbProvider } from './context/DbContext';

// Component Imports
import Header from './components/Header';
const InventoryTable = lazy(() => import('./components/InventoryTable'));
const AddItemModal = lazy(() => import('./components/AddItemModal'));
const EditItemModal = lazy(() => import('./components/EditItemModal'));
const MoveStockModal = lazy(() => import('./components/MoveStockModal'));
const MovePickerModal = lazy(() => import('./components/MovePickerModal'));
const ImportDataModal = lazy(() => import('./components/ImportDataModal'));
const GenerateReportModal = lazy(() => import('./components/GenerateReportModal'));
const ReportPreviewModal = lazy(() => import('./components/ReportPreviewModal'));
import NavigationView from './components/NavigationView';
const BarcodeScannerModal = lazy(() => import('./components/BarcodeScannerModal'));
const BarcodeSheetModal = lazy(() => import('./components/PrintBarcodeModal'));
const GenerateBarcodeSheetModal = lazy(() => import('./components/GenerateBarcodeSheetModal'));
const DesktopDashboard = lazy(() => import('./components/DesktopDashboard'));
const ActivityPage = lazy(() => import('./components/ActivityPage'));
const DashboardMetricDetail = lazy(() => import('./components/DashboardMetricDetail'));
const TailoredExportModal = lazy(() => import('./components/TailoredExportModal'));
const SelectPrintLocationModal = lazy(() => import('./components/SelectPrintLocationModal'));
const InventoryManagementModal = lazy(() => import('./components/InventoryManagementModal'));
const DatabaseAudit = lazy(() => import('./components/DatabaseAudit'));
const SageCheck = lazy(() => import('./components/SageCheck'));
const LocationsPage = lazy(() => import('./components/LocationsPage'));
const CategoriesPage = lazy(() => import('./components/CategoriesPage'));
const CycleCountView = lazy(() => import('./components/CycleCountView'));
import type { CycleCountPostPayload } from './components/CycleCountView';
import Toast from './components/Toast';
import MobileDashboard from './components/MobileDashboard';
import AdminHub from './components/AdminHub';
import type { DashboardMetricDetailView } from './components/DashboardMetricDetail';

// Admin Components
import CategoryManager from './components/CategoryManager';
import LocationManager from './components/LocationManager';

// Icon Imports
import { MagnifyingGlassIcon } from './components/icons/MagnifyingGlassIcon';
import MobileFooter from './components/MobileFooter';
import CatalogTabs from './components/CatalogTabs';

// Types
type ReceiptRow = Pick<Stock, 'itemId' | 'locationId' | 'quantity' | 'source'> & {
  poNumber: string;
  subLocationDetail: string;
};

type ViewType =
  | 'all'
  | 'categories'
  | 'locations'
  | 'dashboard'
  | 'dashboard-sku'
  | 'dashboard-warehouse-load'
  | 'dashboard-critical-alerts'
  | 'admin-hub'
  | 'admin-categories'
  | 'admin-locations'
  | 'admin-audit'
  | 'admin-activity'
  | 'exceptions'
  | 'cycle-count'
  | 'inventory-management'
  | 'import-export';

/** Views that mount InventoryTable (where searchQuery is applied). */
const INVENTORY_LIST_VIEWS: ViewType[] = ['all', 'categories', 'locations'];

type BarcodeGeneratorPrintType = 'selected' | 'category' | 'location' | 'search' | 'bins';

interface BarcodeGeneratorContext {
  selectedItemIds?: string[];
  initialPrintType: BarcodeGeneratorPrintType;
  zIndexClassName?: string;
  initialLocationId?: string;
}

interface CategoryDefinition {
  id: string; // name
  subCategories: string[];
}

const DEFAULT_LOCATIONS: Location[] = [
  { id: 'wh-j', name: 'WH-J', subLocationPrompt: 'SHELF or RACK' },
  { id: 'wh-c', name: 'WH-C' },
  { id: 'wh-k', name: 'WH-K' },
  { id: 'prod', name: 'PROD', subLocationPrompt: 'SHELF, OFFICE, or ROOM' },
  { id: 'inspect', name: 'INSPECT' },
];

const omitUndefinedFields = <T extends Record<string, unknown>>(obj: T): T =>
  Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined && !(typeof value === 'number' && Number.isNaN(value))),
  ) as T;

const sanitizeInventoryItem = (item: InventoryItem): InventoryItem => {
  const threeYearAvgRaw = item.threeYearAvg;
  const sageQtyRaw = item.sageQty;
  const threeYearAvg =
    threeYearAvgRaw !== undefined && threeYearAvgRaw !== null && Number.isFinite(Number(threeYearAvgRaw))
      ? Number(threeYearAvgRaw)
      : undefined;
  const sageQty =
    sageQtyRaw !== undefined && sageQtyRaw !== null && Number.isFinite(Number(sageQtyRaw))
      ? Number(sageQtyRaw)
      : undefined;

  // Firestore rejects `undefined` field values — omit optional empties instead of writing them.
  return omitUndefinedFields({
    id: item.id.toUpperCase().trim(),
    name: item.name || item.description || 'UNNAMED',
    description: item.description || '',
    category: item.category || '',
    subCategory: item.subCategory || '',
    subCategory1: item.subCategory1 || [],
    subCategory2: item.subCategory2 || [],
    subCategory3: item.subCategory3 || '',
    lowAlertQuantity: Number(item.lowAlertQuantity || 0),
    price: Number(item.price || 0),
    priorUsage: (item.priorUsage || []).map(u => ({ year: Number(u.year), usage: Number(u.usage) })),
    color: item.color || '',
    threeYearAvg,
    sageQty,
    sageAsOf: (item.sageAsOf || '').trim() || undefined,
    sageOnPO: item.sageOnPO !== undefined && item.sageOnPO !== null && Number.isFinite(Number(item.sageOnPO)) ? Number(item.sageOnPO) : undefined,
    sageBins: Array.isArray(item.sageBins) && item.sageBins.length > 0 ? item.sageBins.map(String) : undefined,
  }) as InventoryItem;
};

const sanitizeStockItem = (stockItem: Stock): Stock => {
  const itemId = stockItem.itemId.toUpperCase().trim();
  const locationId = stockItem.locationId.toLowerCase().trim();
  const docId = `${itemId}_${locationId}`;

  return {
    itemId,
    locationId,
    quantity: Number(stockItem.quantity),
    source: stockItem.source || 'OH',
    subLocationDetail: (stockItem.source || 'OH') === 'PO' ? (stockItem.subLocationDetail || '') : (stockItem.subLocationDetail || '').trim() || DEFAULT_BIN,
    locationBarcode: stockItem.locationBarcode || '',
    poNumber: stockItem.poNumber || '',
    dateReceived: stockItem.dateReceived || '',
    docId,
  };
};

const sanitizePurchaseOrderRecord = (record: PurchaseOrderRecord): PurchaseOrderRecord => {
  const poNumber = (record.poNumber || '').toUpperCase().trim();
  const arrivalDates = Array.from(new Set((record.arrivalDates || []).map(date => (date || '').trim()).filter(Boolean))).sort();
  const itemIds = Array.from(new Set((record.itemIds || []).map(itemId => (itemId || '').toUpperCase().trim()).filter(Boolean))).sort();

  return {
    poNumber,
    vendor: (record.vendor || '').trim(),
    notes: (record.notes || '').trim(),
    arrivalDates,
    itemIds,
    createdDate: record.createdDate || arrivalDates[0] || '',
    updatedDate: record.updatedDate || new Date().toISOString().split('T')[0],
    docId: poNumber,
  };
};

interface AppProps {
  userEmail?: string | null;
  onSignOut: () => void | Promise<void>;
}

const App: React.FC<AppProps> = ({ userEmail, onSignOut }) => {
  // -- State --
  const [locations, setLocations] = useState<Location[]>(DEFAULT_LOCATIONS);
  const [definedCategories, setDefinedCategories] = useState<CategoryDefinition[]>([]);

  const [isAddItemModalOpen, setAddItemModalOpen] = useState(false);
  const [isEditModalOpen, setEditModalOpen] = useState(false);
  const [isMoveModalOpen, setMoveModalOpen] = useState(false);
  const [isMovePickerOpen, setMovePickerOpen] = useState(false);
  const [isReportModalOpen, setReportModalOpen] = useState(false);
  const [isScannerOpen, setScannerOpen] = useState(false);
  const [barcodeGeneratorContext, setBarcodeGeneratorContext] = useState<BarcodeGeneratorContext | null>(null);
  const [isInventoryMgmtOpen, setInventoryMgmtOpen] = useState(false);
  const unsavedInventoryChanges = useRef(0);
  const handleUnsavedInventoryChange = useCallback((count: number) => { unsavedInventoryChanges.current = count; }, []);
  /** Asks before leaving Inventory management with unsaved edits. True means it's fine to leave. */
  const confirmLeaveInventoryManagement = useCallback(() => {
    const count = unsavedInventoryChanges.current;
    if (count === 0) return true;
    const leave = window.confirm(`You have ${count} unsaved ${count === 1 ? 'change' : 'changes'} in Inventory management. Leave without saving?`);
    if (leave) unsavedInventoryChanges.current = 0;
    return leave;
  }, []);
  const [inventoryMgmtMode, setInventoryMgmtMode] = useState<'ADD' | 'EDIT' | 'AUDIT' | 'MOVE'>('ADD');
  const [inventoryMgmtFilters, setInventoryMgmtFilters] = useState<{ categories?: string[]; locations?: string[] }>({});
  const [inventoryMgmtItemIds, setInventoryMgmtItemIds] = useState<string[]>([]);

  const [itemToDelete, setItemToDelete] = useState<string | null>(null);
  const [itemToPrint, setItemToPrint] = useState<InventoryItem | null>(null);

  const [printableLabels, setPrintableLabels] = useState<PrintableLabel[] | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const [currentView, setCurrentView] = useState<ViewType>('dashboard');
  // A count sheet's QR code links to "/?sheet=<id>": open Cycle count on that sheet's Enter counts screen.
  const [scannedSheetId, setScannedSheetId] = useState(() => new URLSearchParams(window.location.search).get('sheet')?.trim() || '');
  useEffect(() => {
    if (!scannedSheetId) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('sheet');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    setCurrentView('cycle-count');
  }, [scannedSheetId]);
  const clearScannedSheet = useCallback(() => setScannedSheetId(''), []);

  const [itemToEdit, setItemToEdit] = useState<InventoryItem | null>(null);
  const [itemToMove, setItemToMove] = useState<InventoryItem | null>(null);
  const [itemToDuplicate, setItemToDuplicate] = useState<InventoryItem | null>(null);

  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [reportData, setReportData] = useState<ReportDataItem[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const [hasAdminClaim, setIsAdmin] = useState(false);
  // Preview builds only: lets an admin see the app the way staff do. It only hides
  // admin screens and buttons; Firestore rules still treat the account as an admin.
  const canViewAsStaff = useMemo(() => {
    const host = window.location.hostname;
    return host === 'localhost' || host === '127.0.0.1' || (host.endsWith('.vercel.app') && host !== 'digitgit.vercel.app');
  }, []);
  const [viewAsStaff, setViewAsStaff] = useState(false);
  const isAdmin = hasAdminClaim && !(canViewAsStaff && viewAsStaff);
  const adminViews = new Set<ViewType>(['admin-hub', 'admin-categories', 'admin-locations', 'admin-audit', 'admin-activity', 'inventory-management', 'import-export']);
  useEffect(() => {
    let active = true;
    void auth.currentUser?.getIdTokenResult().then(result => {
      if (active) setIsAdmin(result.claims.admin === true);
    }).catch(console.error);
    return () => { active = false; };
  }, []);

  const [filterCategories, setFilterCategories] = useState<string[]>([]);
  const [filterLocations, setFilterLocations] = useState<string[]>([]);
  const [filterLowStock, setFilterLowStock] = useState(false);
  const [navigationCategoryLink, setNavigationCategoryLink] = useState<string | null>(null);
  const [navigationLocationLink, setNavigationLocationLink] = useState<string | null>(null);

  const { items, stock, purchaseOrders, categoryHierarchyDoc, isLoading, error, syncWarning } = useInventoryData();

  // Derive a simple category -> list of subcategories map for modals/filters
  const categoryHierarchy = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const hierarchyEntries =
      categoryHierarchyDoc && typeof categoryHierarchyDoc === 'object'
        ? Object.entries(categoryHierarchyDoc).filter(([main]) => (main || '').trim().length > 0)
        : [];
    const hasHierarchyDoc = hierarchyEntries.length > 0;

    const ensure = (cat: string) => {
      const key = (cat || '').trim();
      if (!key) return null;
      if (!map.has(key)) map.set(key, new Set<string>());
      return map.get(key)!;
    };

    const ingestDoc = (main: string, node: any) => {
      const set = ensure(main);
      if (!node || typeof node !== 'object') return;
      Object.entries(node).forEach(([subKey, value]) => {
        set.add(subKey);
        if (typeof value === 'object' && value !== null) {
          if (Array.isArray(value)) {
            value.forEach((leaf: any) => {
              if (typeof leaf === 'string' && leaf.trim()) set.add(leaf);
            });
          } else {
            Object.entries(value as Record<string, any>).forEach(([innerKey, innerVal]) => {
              set.add(innerKey);
              if (Array.isArray(innerVal)) {
                innerVal.forEach((leaf: any) => {
                  if (typeof leaf === 'string' && leaf.trim()) set.add(leaf);
                });
              }
            });
          }
        }
      });
    };

    if (hasHierarchyDoc) {
      hierarchyEntries.forEach(([main, node]) => {
        const set = ensure(main);
        if (!set) return;
        ingestDoc(main, node);
      });
    }

    items.forEach(item => {
      const categoryKey = (item.category || '').trim();
      if (!categoryKey) return;
      if (hasHierarchyDoc && !map.has(categoryKey)) return;

      const set = ensure(categoryKey);
      if (!set) return;
      const add = (val?: string | null | undefined) => {
        if (val && val.trim()) set.add(val);
      };
      add(item.subCategory);
      add(item.subCategory3);
      if (Array.isArray(item.subCategory1)) item.subCategory1.forEach(add);
      if (Array.isArray(item.subCategory2)) item.subCategory2.forEach(add);
    });

    const result: Record<string, string[]> = {};
    map.forEach((set, key) => {
      result[key] = Array.from(set);
    });
    return result;
  }, [items, categoryHierarchyDoc]);

  // Ensure TypeScript sees the correct Firestore type for the imported db
  const firestoreDb = db as Firestore;

  const showToast = useCallback((message: string, type: 'success' | 'error') => {
    setToast({ message, type });
  }, []);

  const saveLocationOrder = useCallback(
    async (orderedLocationIds: string[]) => {
      await setDoc(doc(firestoreDb, 'settings', 'locationOrder'), { ids: orderedLocationIds }, { merge: true });
    },
    [firestoreDb],
  );

  // -- Fetch Data --
  useEffect(() => {
    const fetchAuxData = async () => {
      try {
        // Fetch Locations + persisted location order
        const [locSnap, locationOrderSnap] = await Promise.all([
          getDocs(collection(firestoreDb, 'locations')),
          getDoc(doc(firestoreDb, 'settings', 'locationOrder')),
        ]);
        if (!locSnap.empty) {
          const fetchedLocations = locSnap.docs.map(d => ({ id: d.id, ...d.data() } as Location));
          const persistedOrder =
            locationOrderSnap.exists() && Array.isArray(locationOrderSnap.data()?.ids)
              ? (locationOrderSnap.data()?.ids as string[])
              : [];

          setLocations(prev => {
            const fetchedById = new Map(fetchedLocations.map(loc => [loc.id, loc]));
            const ordered: Location[] = [];

            if (persistedOrder.length > 0) {
              persistedOrder.forEach(id => {
                const next = fetchedById.get(id);
                if (!next) return;
                ordered.push(next);
                fetchedById.delete(id);
              });
            } else {
              prev.forEach(existing => {
                const next = fetchedById.get(existing.id);
                if (!next) return;
                ordered.push(next);
                fetchedById.delete(existing.id);
              });
            }

            ordered.push(...Array.from(fetchedById.values()));
            return ordered;
          });
        }

        // Fetch Categories
        const catSnap = await getDocs(collection(firestoreDb, 'categories'));
        if (!catSnap.empty) {
          setDefinedCategories(catSnap.docs.map(d => ({ id: d.id, ...d.data() } as CategoryDefinition)));
        }
      } catch (e) {
        console.warn('Using defaults for locations/categories.', e);
      }
    };
    fetchAuxData();
  }, [firestoreDb]);

  // --- HANDLERS ---

  const locationNameOf = useCallback((id: string) => locations.find(loc => loc.id === id)?.name || id, [locations]);
  const binTextOf = useCallback((locationId: string, bin?: string) => binLabel(locationNameOf(locationId), bin), [locationNameOf]);

  const handleDeleteItem = useCallback(
    async (itemId: string) => {
      try {
        const batch = writeBatch(firestoreDb);
        batch.delete(doc(firestoreDb, 'inventory', itemId));
        const q = query(collection(firestoreDb, 'stock'), where('itemId', '==', itemId));
        const snap = await getDocs(q);
        snap.docs.forEach(d => batch.delete(d.ref));
        await batch.commit();
        const gone = items.find(i => i.id === itemId);
        void recordActivity(firestoreDb, { kind: 'delete', title: `Deleted part ${itemId}`, lines: [{ itemId, text: `Deleted ${itemId}${gone?.description ? ` (${gone.description})` : ''} and its stock` }] });
        showToast(`SKU ${itemId} purged.`, 'success');
        setItemToDelete(null);
        setEditModalOpen(false);
      } catch (e) {
        console.error(e);
        showToast('Deletion failed.', 'error');
      }
    },
    [showToast, firestoreDb, items],
  );

  const handleAddItem = useCallback(
    async (item: InventoryItem, stockEntries: Omit<Stock, 'itemId'>[]) => {
      try {
        const batch = writeBatch(firestoreDb);
        batch.set(doc(firestoreDb, 'inventory', item.id.toUpperCase()), sanitizeInventoryItem(item));
        stockEntries.forEach(se => {
          const stockItem = sanitizeStockItem({ ...se, itemId: item.id } as Stock);
          batch.set(doc(firestoreDb, 'stock', stockItem.docId!), stockItem);
        });
        await batch.commit();
        const id = item.id.toUpperCase();
        const placed = stockEntries.map(se => `${binTextOf(se.locationId, se.subLocationDetail)} ${Number(se.quantity).toLocaleString()}`).join(', ');
        void recordActivity(firestoreDb, { kind: 'add', title: `Added part ${id}`, lines: [{ itemId: id, text: `Added ${id} “${item.description}”${placed ? ` at ${placed}` : ''}` }] });
        setAddItemModalOpen(false);
        setItemToDuplicate(null);
        showToast(`Item added.`, 'success');
      } catch (e) {
        console.error(e);
        showToast('Failed to add item.', 'error');
      }
    },
    [showToast, firestoreDb, binTextOf],
  );

  // Updated Bulk Edit Handler to support new hierarchy
  const handleImport = useCallback(
    async (newItems: InventoryItem[], newStock: Stock[]) => {
      try {
        const categoriesToCreate = new Set<string>();
        if (newItems.length + newStock.length > 450) throw new Error('Import too large.');
        const validCategories = new Set(
          definedCategories
            .map(cat => cat.id.toUpperCase().trim())
            .filter(Boolean),
        );
        items
          .map(item => item.category?.toUpperCase().trim())
          .filter(Boolean)
          .forEach(cat => validCategories.add(cat!));
        const validLocations = new Set(locations.map(loc => loc.id.toLowerCase().trim()));
        const existingItemIds = new Set(items.map(item => item.id.toUpperCase().trim()));
        const errors: string[] = [];
        const seenImportedItems = new Set<string>();
        const importedItemIds = new Set<string>();
        const seenStockKeys = new Set<string>();
        const isValidDate = (value: string) => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
          const parsed = new Date(`${value}T00:00:00Z`);
          return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
        };

        newItems.forEach(item => {
          const sku = item.id?.toUpperCase().trim();
          if (!sku) {
            errors.push('Import item is missing SKU ID.');
            return;
          }
          if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(sku)) {
            errors.push(`Invalid SKU format "${item.id}".`);
          }
          if (seenImportedItems.has(sku)) {
            errors.push(`Duplicate SKU "${sku}" in import payload.`);
          }
          seenImportedItems.add(sku);
          importedItemIds.add(sku);
          if (!item.description?.trim()) {
            errors.push(`Missing description for SKU ${sku}.`);
          }
          const cat = item.category?.toUpperCase().trim();
          if (!cat) {
            errors.push(`Missing category for SKU ${sku}.`);
          } else if (!validCategories.has(cat)) {
            // Allow seed/import of new categories (e.g. DIGITS from EM Digit Inventory).
            validCategories.add(cat);
            categoriesToCreate.add(cat);
          }
        });

        newStock.forEach(entry => {
          const sku = entry.itemId?.toUpperCase().trim();
          const loc = entry.locationId?.toLowerCase().trim();
          if (!sku) {
            errors.push('Stock row is missing SKU ID.');
            return;
          }
          if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(sku)) {
            errors.push(`Invalid stock SKU format "${entry.itemId}".`);
          }
          if (!loc) {
            errors.push(`Missing location for SKU ${sku}.`);
          } else if (!validLocations.has(loc)) {
            errors.push(`Unknown location "${loc}" for SKU ${sku}.`);
          }
          if (loc) {
            const stockKey = `${sku}|${loc}`;
            if (seenStockKeys.has(stockKey)) {
              errors.push(`Duplicate stock row for SKU ${sku} at location ${loc}.`);
            }
            seenStockKeys.add(stockKey);
          }
          if (!importedItemIds.has(sku) && !existingItemIds.has(sku)) {
            errors.push(`Stock row references unknown SKU ${sku}.`);
          }
          const quantity = Number(entry.quantity);
          if (!Number.isSafeInteger(quantity) || quantity < 0) {
            errors.push(`Invalid quantity for SKU ${sku} at ${loc || 'unknown location'}.`);
          }
          if (!entry.source) {
            errors.push(`Missing source for SKU ${sku}.`);
          } else if (entry.source !== 'OH' && entry.source !== 'PO') {
            errors.push(`Invalid source for SKU ${sku}. Use OH or PO.`);
          }
          if (entry.dateReceived && !isValidDate(entry.dateReceived.trim())) {
            errors.push(`Invalid dateReceived for SKU ${sku}. Use YYYY-MM-DD.`);
          }
        });

        if (errors.length > 0) {
          const maxErrors = 12;
          const visibleErrors = errors.slice(0, maxErrors).join('\n');
          const remaining = errors.length - maxErrors;
          throw new Error(`${visibleErrors}${remaining > 0 ? `\n...and ${remaining} more issue(s).` : ''}`);
        }
        if (newItems.length + newStock.length + categoriesToCreate.size > 450) {
          throw new Error('Import too large after accounting for new categories.');
        }
        // Detect legacy document IDs and ambiguous duplicate entries before
        // attempting any writes. No live stock is changed during discovery.
        const normalizedStock = newStock.map(entry => sanitizeStockItem({
          ...entry, itemId: entry.itemId.toUpperCase().trim(),
          locationId: entry.locationId.toLowerCase().trim(),
        } as Stock));
        const matching = await Promise.all(normalizedStock.map(entry => getDocs(query(
          collection(firestoreDb, 'stock'),
          where('itemId', '==', entry.itemId), where('locationId', '==', entry.locationId),
        ))));
        if (matching.some(result => result.size > 1)) {
          throw new Error('Duplicate stock documents detected. Reconcile before importing.');
        }
        const refs = normalizedStock.map((entry, index) =>
          matching[index].docs[0]?.ref || doc(firestoreDb, 'stock', entry.docId!)
        );
        // Atomic import: verify quantities against the user's last-displayed
        // stock snapshot, then commit metadata, items, and stock together.
        // A concurrent write forces a retry and a stale-value rejection.
        await runTransaction(firestoreDb, async tx => {
          const docs = await Promise.all(refs.map(ref => tx.get(ref)));
          normalizedStock.forEach((entry, index) => {
            const current = docs[index];
            const previous = current.exists() ? Number(current.data().quantity) : 0;
            const shownEntries = stock.filter(row =>
              row.itemId === entry.itemId && row.locationId === entry.locationId);
            const shownQty = shownEntries.reduce((sum, row) => sum + Number(row.quantity), 0);
            if (shownEntries.length > 1 || !Number.isSafeInteger(previous) ||
                !Number.isSafeInteger(shownQty) || shownQty !== previous) {
              throw new Error(`Stock changed for ${entry.itemId} at ${entry.locationId}. Refresh before importing.`);
            }
          });
          categoriesToCreate.forEach(cat => {
            tx.set(doc(firestoreDb, 'categories', cat),
              { id: cat, subCategories: [] }, { merge: true });
          });
          newItems.forEach(item => tx.set(
            doc(firestoreDb, 'inventory', item.id.toUpperCase()),
            sanitizeInventoryItem(item), { merge: true },
          ));
          normalizedStock.forEach((entry, index) => {
            const existing = docs[index].exists() ? docs[index].data() as Stock : null;
            tx.set(refs[index], { ...existing, ...entry });
          });
        });
        void recordActivity(firestoreDb, {
          kind: 'import',
          title: `Imported ${newItems.length} ${newItems.length === 1 ? 'part' : 'parts'} from CSV`,
          lines: newItems.map(item => {
            const placed = newStock.filter(s => s.itemId.toUpperCase() === item.id.toUpperCase())
              .map(s => `${binTextOf(s.locationId, s.subLocationDetail)} ${Number(s.quantity).toLocaleString()}`).join(', ');
            return { itemId: item.id.toUpperCase(), text: `Imported from CSV${placed ? `: ${placed}` : ''}` };
          }),
        });
        showToast(`Import processed.`, 'success');
      } catch (e: any) {
        console.error(e);
        showToast(e.message || 'Import failed.', 'error');
        throw e;
      }
    },
    [showToast, firestoreDb, definedCategories, items, locations, stock, binTextOf],
  );


  const handleQuickExport = useCallback((fields: string[] = ['category']) => {
    const blob = new Blob([createInventoryCsv(items, stock, fields)], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = `inventory_export.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Export complete.', 'success');
  }, [items, stock, showToast]);

  const handleEditItem = useCallback(
    async (item: InventoryItem, updatedStock: Stock[], expectedItem: InventoryItem, expectedStock: Stock[]) => {
      try {
        await saveItemEdit(firestoreDb, sanitizeInventoryItem(item), updatedStock, expectedItem, expectedStock);
        const changed = [describeItemChanges(expectedItem, item), ...describeStockChanges(expectedStock, updatedStock, locationNameOf)].filter(Boolean);
        if (changed.length) void recordActivity(firestoreDb, { kind: 'edit', title: `Edited ${item.id}`, lines: changed.map(text => ({ itemId: item.id, text })) });
        setEditModalOpen(false);
        setItemToEdit(null);
        showToast(`SKU ${item.id} updated.`, 'success');
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Update failed.', 'error');
        throw error;
      }
    }, [showToast, firestoreDb, locationNameOf],
  );
  const handleMoveStock = useCallback(
    async (itemId: string, from: string, to: string, qty: number, detail?: string) => {
      try {
        const balances = await transferStock(firestoreDb, auth.currentUser?.email || '', itemId, from, to, qty, detail);
        return balances;
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Transfer failed.', 'error');
        throw error;
      }
    }, [firestoreDb, showToast],
  );
  const handleInventoryManagement = useCallback(
    async (mode: 'ADD' | 'EDIT' | 'AUDIT' | 'MOVE', payload: any, effectiveDate: string) => {
      try {
        if (mode === 'ADD') {
          const addKind = Array.isArray(payload) ? 'new' : payload?.kind === 'existing' ? 'existing' : 'new';
          const rows: any[] = Array.isArray(payload) ? payload : Array.isArray(payload?.rows) ? payload.rows : [];
          const batch = writeBatch(firestoreDb);
          if (addKind === 'existing') {
            const groupedRows = rows.reduce<Record<string, ReceiptRow>>((acc, row) => {
              const itemId = row?.itemId?.toUpperCase().trim();
              const locationId = row?.locationId?.toLowerCase().trim();
              const quantity = Number(row?.quantity) || 0;
              const poNumber = typeof row?.poNumber === 'string' ? row.poNumber.trim().toUpperCase() : '';

              if (!itemId || !locationId || quantity <= 0) return acc;

              const key = `${itemId}|${locationId}`;
              if (!acc[key]) {
                acc[key] = {
                  itemId,
                  locationId,
                  quantity: 0,
                  source: row?.source === 'PO' ? 'PO' : 'OH',
                  poNumber: row?.source === 'PO' ? poNumber : '',
                  subLocationDetail: typeof row?.subLocationDetail === 'string' ? row.subLocationDetail.trim() : '',
                };
              }

              acc[key].quantity += quantity;
              if (row?.source === 'PO' || row?.source === 'OH') {
                acc[key].source = row.source;
                acc[key].poNumber = row.source === 'PO' ? poNumber : '';
              }
              if (typeof row?.subLocationDetail === 'string' && row.subLocationDetail.trim()) {
                acc[key].subLocationDetail = row.subLocationDetail.trim();
              }

              return acc;
            }, {});

            const staged = Object.values(groupedRows).filter(row =>
              items.some(item => item.id === row.itemId)
            );
            if (!staged.length) throw new Error('No valid existing inventory rows were staged.');
            // Discover actual Firestore document IDs (including legacy IDs)
            // before the transaction, and reject ambiguous duplicate records.
            const matches = await Promise.all(staged.map(row => getDocs(query(
              collection(firestoreDb, 'stock'),
              where('itemId', '==', row.itemId), where('locationId', '==', row.locationId),
            ))));
            if (matches.some(result => result.size > 1)) {
              throw new Error('Duplicate stock records detected; reconcile before receiving.');
            }
            const refs = staged.map((row, index) =>
              matches[index].docs[0]?.ref || doc(firestoreDb, 'stock', `${row.itemId}_${row.locationId}`)
            );
            await runTransaction(firestoreDb, async tx => {
              const docs = await Promise.all(refs.map(ref => tx.get(ref)));
              staged.forEach((row, index) => {
                const current = docs[index];
                const existing = current.exists() ? current.data() as Stock : null;
                const previous = existing ? Number(existing.quantity) : 0;
                if (!Number.isSafeInteger(previous) || previous < 0 ||
                    !Number.isSafeInteger(row.quantity) || row.quantity <= 0 ||
                    !Number.isSafeInteger(previous + row.quantity)) {
                  throw new Error('Invalid stock quantity; reconcile before receiving.');
                }
                // Keep existing barcode, source, and receipt history unless
                // the receipt explicitly supplies replacement metadata.
                const record = sanitizeStockItem({
                  itemId: row.itemId, locationId: row.locationId,
                  quantity: previous + row.quantity,
                  source: row.source || existing?.source || 'OH',
                  subLocationDetail: row.subLocationDetail || existing?.subLocationDetail || DEFAULT_BIN,
                  locationBarcode: existing?.locationBarcode || '',
                  poNumber: row.source === 'PO' ? row.poNumber : existing?.poNumber || '',
                  dateReceived: effectiveDate || existing?.dateReceived || '',
                } as Stock);
                tx.set(current.ref, record);
              });
            });
          } else {
            rows.forEach((row: any) => {
              if (!row.id || !row.category || !row.locationId) return;
              const draft: InventoryItem = {
                id: row.id,
                name: row.description || row.id,
                description: row.description || '',
                category: row.category,
                subCategory1: Array.isArray(row.subCategory1) ? row.subCategory1 : [],
                subCategory2: Array.isArray(row.subCategory2) ? row.subCategory2 : [],
                subCategory3: typeof row.subCategory3 === 'string' ? row.subCategory3 : '',
                subCategory: row.subCategory || '',
                priorUsage: [],
                lowAlertQuantity: Number(row.lowAlertQuantity) || 0,
                price: Number(row.price) || 0,
              };
              const sanitized = { ...sanitizeInventoryItem(draft), lastModified: effectiveDate } as any;
              batch.set(doc(firestoreDb, 'inventory', sanitized.id), sanitized);
              if (row.quantity) {
                const stockRecord = sanitizeStockItem({
                  itemId: sanitized.id,
                  locationId: row.locationId,
                  quantity: Number(row.quantity) || 0,
                  source: row.source || 'OH',
                  subLocationDetail: row.subLocationDetail || '',
                  locationBarcode: row.locationBarcode || '',
                  poNumber: row.source === 'PO' ? row.poNumber || '' : '',
                  dateReceived: effectiveDate,
                } as Stock);
                batch.set(doc(firestoreDb, 'stock', stockRecord.docId!), stockRecord);
              }
            });
          }
          if (addKind !== 'existing') await batch.commit();
          const addLines: AdminActivityLine[] = addKind === 'existing'
            ? rows.filter((row: any) => row?.itemId && Number(row?.quantity) > 0).map((row: any) => ({
                itemId: String(row.itemId).toUpperCase().trim(),
                text: `Received ${Number(row.quantity).toLocaleString()} at ${binTextOf(String(row.locationId).toLowerCase().trim(), row.subLocationDetail)}${row.source === 'PO' && row.poNumber ? ` (PO ${String(row.poNumber).toUpperCase()})` : ''}`,
              }))
            : rows.filter((row: any) => row?.id && row?.category && row?.locationId).map((row: any) => ({
                itemId: String(row.id).toUpperCase().trim(),
                text: `Added ${String(row.id).toUpperCase().trim()} “${row.description || ''}”${row.quantity ? ` with ${Number(row.quantity).toLocaleString()} at ${binTextOf(String(row.locationId).toLowerCase().trim(), row.subLocationDetail)}` : ''}`,
              }));
          if (addLines.length) void recordActivity(firestoreDb, { kind: addKind === 'existing' ? 'receive' : 'add', title: addKind === 'existing' ? `Received stock for ${addLines.length} ${addLines.length === 1 ? 'line' : 'lines'}` : `Added ${addLines.length} new ${addLines.length === 1 ? 'part' : 'parts'}`, lines: addLines });
          showToast('Inventory batch processed.', 'success');
        } else if (mode === 'EDIT') {
          if (Array.isArray(payload?.itemChanges)) {
            type ItemChange = {
              originalId: string; newId: string; description: string; category: string;
              subCategory?: string; subCategory1?: string[]; subCategory2?: string[];
              subCategory3?: string;
            };
            const changes = (payload.itemChanges as ItemChange[]).map(change => ({
              ...change, originalId: (change.originalId || '').toUpperCase().trim(),
              newId: (change.newId || '').toUpperCase().trim(),
            }));
            if (!changes.length || changes.length > 75) throw new Error('Select 1–75 items to edit.');
            const sources = new Set<string>();
            const destinations = new Set<string>();
            for (const change of changes) {
              if (!change.originalId || !change.newId || sources.has(change.originalId) ||
                  destinations.has(change.newId)) throw new Error('Invalid or duplicate SKU change.');
              sources.add(change.originalId);
              destinations.add(change.newId);
            }
            if (changes.some(change => change.originalId !== change.newId &&
                sources.has(change.newId))) {
              throw new Error('Renaming to another selected SKU is not supported. Rename one at a time.');
            }
            // Discover document IDs, including historical noncanonical stock IDs.
            // Keep the migration in one transaction so existing quantities cannot
            // be replaced with browser-cached values.
            const moving = changes.filter(change => change.newId !== change.originalId);
            const stockSnapshots = await Promise.all(moving.flatMap(change => [
              getDocs(query(collection(firestoreDb, 'stock'), where('itemId', '==', change.originalId))),
              getDocs(query(collection(firestoreDb, 'stock'), where('itemId', '==', change.newId))),
            ]));
            const migrations = moving.map((change, index) => {
              const source = stockSnapshots[index * 2].docs;
              const destination = stockSnapshots[index * 2 + 1].docs;
              const ids = new Set<string>();
              for (const entry of source) {
                const locationId = String(entry.data().locationId || '').toLowerCase().trim();
                if (!locationId || ids.has(locationId)) {
                  throw new Error(`Duplicate or invalid source stock for ${change.originalId}.`);
                }
                ids.add(locationId);
              }
              if (destination.length) {
                throw new Error(`Destination SKU ${change.newId} already has stock. Reconcile before renaming.`);
              }
              return { source };
            });
            const itemRefs = changes.map(change => ({
              source: doc(firestoreDb, 'inventory', change.originalId),
              destination: doc(firestoreDb, 'inventory', change.newId),
            }));
            const migrationRefs = migrations.flatMap(({ source }, index) =>
              source.map(entry => {
                const locationId = String(entry.data().locationId).toLowerCase().trim();
                return {
                  source: entry.ref,
                  destination: doc(firestoreDb, 'stock', `${moving[index].newId}_${locationId}`),
                  locationId,
                  newId: moving[index].newId,
                };
              })
            );
            if (changes.length * 2 + migrationRefs.length * 2 > 450) {
              throw new Error('Too many stock records for one rename. Split this edit into smaller groups.');
            }
            await runTransaction(firestoreDb, async tx => {
              const sourceItems = await Promise.all(itemRefs.map(refs => tx.get(refs.source)));
              const destItems = await Promise.all(itemRefs.map((refs, index) =>
                changes[index].newId === changes[index].originalId
                  ? tx.get(refs.source) : tx.get(refs.destination)));
              const stockPairs = await Promise.all(migrationRefs.map(async refs => ({
                refs, source: await tx.get(refs.source), destination: await tx.get(refs.destination),
              })));
              changes.forEach((change, index) => {
                const sourceSnap = sourceItems[index];
                if (!sourceSnap.exists()) throw new Error(`SKU ${change.originalId} no longer exists.`);
                if (change.newId !== change.originalId && destItems[index].exists()) {
                  throw new Error(`SKU ${change.newId} already exists. Cannot overwrite it.`);
                }
              });
              stockPairs.forEach(({ source, destination, refs }) => {
                if (!source.exists() || destination.exists()) {
                  throw new Error(`Stock changed for ${refs.locationId}; refresh before renaming.`);
                }
                const qty = Number(source.data().quantity);
                if (!Number.isSafeInteger(qty) || qty < 0) throw new Error('Invalid stock quantity.');
              });
              changes.forEach((change, index) => {
                const currentItem = sourceItems[index].data() as InventoryItem;
                const nextSub1 = Array.isArray(change.subCategory1) ? change.subCategory1 : currentItem.subCategory1 || [];
                const nextSub2 = Array.isArray(change.subCategory2) ? change.subCategory2 : currentItem.subCategory2 || [];
                const nextSub3 = change.subCategory3 ?? change.subCategory ?? currentItem.subCategory3 ?? currentItem.subCategory ?? '';
                const updated = sanitizeInventoryItem({
                  ...currentItem, id: change.newId,
                  name: change.description?.trim() || currentItem.name || change.newId,
                  description: change.description?.trim() || currentItem.description,
                  category: change.category?.trim() || currentItem.category,
                  subCategory1: nextSub1, subCategory2: nextSub2,
                  subCategory3: nextSub3, subCategory: nextSub3 || nextSub2[0] || nextSub1[0] || '',
                } as InventoryItem);
                tx.set(itemRefs[index].destination, { ...updated, lastModified: effectiveDate }, { merge: true });
                if (change.newId !== change.originalId) tx.delete(itemRefs[index].source);
              });
              stockPairs.forEach(({ refs, source }) => {
                tx.set(refs.destination, renamedStock(source.data() as Stock,
                  refs.newId, refs.locationId, refs.destination.id));
                tx.delete(refs.source);
              });
            });
          } else {
            const batch = writeBatch(firestoreDb);
            payload.ids.forEach((id: string) => {
              if (!id) return;
              const updates: Record<string, unknown> = { lastModified: effectiveDate };
              if (payload.changes.category) updates.category = payload.changes.category;
              if (Array.isArray(payload.changes.subCategory1)) updates.subCategory1 = payload.changes.subCategory1;
              batch.set(doc(firestoreDb, 'inventory', id), updates, { merge: true });
            });
            await batch.commit();
          }
          const editLines: AdminActivityLine[] = Array.isArray(payload?.itemChanges)
            ? (payload.itemChanges as Array<Record<string, any>>).map(change => {
                const originalId = String(change.originalId || '').toUpperCase().trim();
                const newId = String(change.newId || originalId).toUpperCase().trim();
                const before = items.find(i => i.id === originalId);
                return { itemId: newId, text: describeItemChanges(before, { ...change, id: newId, description: change.description?.trim() || before?.description, category: change.category?.trim() || before?.category } as InventoryItem, originalId) };
              })
            : (payload.ids as string[]).filter(Boolean).map(id => ({
                itemId: id,
                text: describeItemChanges(items.find(i => i.id === id), { id, ...(payload.changes.category ? { category: payload.changes.category } : {}), ...(Array.isArray(payload.changes.subCategory1) ? { subCategory1: payload.changes.subCategory1 } : {}) }),
              }));
          const changedLines = editLines.filter(line => line.text);
          if (changedLines.length) void recordActivity(firestoreDb, { kind: 'edit', title: `Edited ${changedLines.length} ${changedLines.length === 1 ? 'part' : 'parts'}`, lines: changedLines });
          showToast('Bulk item updates saved.', 'success');
        } else if (mode === 'AUDIT') {
          const adjustments = (payload as Array<{ itemId: string; locationId: string; qty: number; subLocationDetail?: string }>).map(entry => ({
            itemId: (entry.itemId || '').trim().toUpperCase(),
            locationId: (entry.locationId || '').trim().toLowerCase(),
            quantity: Number(entry.qty),
            subLocationDetail: entry.subLocationDetail,
          }));
          if (!adjustments.length || adjustments.length > 200) {
            throw new Error('An audit must contain 1–200 stock adjustments.');
          }
          const keys = new Set<string>();
          adjustments.forEach(entry => {
            const key = JSON.stringify([entry.itemId, entry.locationId]);
            if (!entry.itemId || !entry.locationId || !Number.isSafeInteger(entry.quantity) ||
                entry.quantity < 0 || keys.has(key)) {
              throw new Error('Invalid or duplicate audit adjustment.');
            }
            keys.add(key);
          });
          // Determine the exact document ID before transacting; legacy stock
          // documents must not be silently duplicated under a canonical ID.
          const matches = await Promise.all(adjustments.map(entry => getDocs(query(
            collection(firestoreDb, 'stock'),
            where('itemId', '==', entry.itemId), where('locationId', '==', entry.locationId),
          ))));
          if (matches.some(result => result.size > 1)) {
            throw new Error('Duplicate stock records detected; reconcile before auditing.');
          }
          const refs = adjustments.map((entry, index) =>
            matches[index].docs[0]?.ref || doc(firestoreDb, 'stock', `${entry.itemId}_${entry.locationId}`)
          );
          await runTransaction(firestoreDb, async tx => {
            const docs = await Promise.all(refs.map(ref => tx.get(ref)));
            adjustments.forEach((entry, index) => {
              const current = docs[index];
              const previous = current.exists() ? current.data() as Stock : null;
              const previousQty = previous ? Number(previous.quantity) : 0;
              const displayedEntries = stock.filter(s => s.itemId === entry.itemId && s.locationId === entry.locationId);
              const displayedQty = displayedEntries.reduce((total, record) => total + Number(record.quantity), 0);
              // A user must refresh/review an audit if stock changed since
              // the quantity displayed when the audit was opened.
              if (displayedEntries.length > 1 || !Number.isSafeInteger(previousQty) ||
                  !Number.isSafeInteger(displayedQty) || displayedQty !== previousQty) {
                throw new Error(`Stock changed for ${entry.itemId} at ${entry.locationId}. Refresh the audit before applying.`);
              }
              if (entry.quantity === 0) {
                if (current.exists()) tx.delete(current.ref);
              } else {
                const next = sanitizeStockItem({
                  itemId: entry.itemId, locationId: entry.locationId,
                  quantity: entry.quantity,
                  source: previous?.source || 'OH',
                  subLocationDetail: (typeof entry.subLocationDetail === 'string'
                    ? entry.subLocationDetail.trim() : previous?.subLocationDetail || '') || DEFAULT_BIN,
                  locationBarcode: previous?.locationBarcode || '',
                  poNumber: previous?.poNumber || '',
                  dateReceived: effectiveDate || previous?.dateReceived || '',
                } as Stock);
                tx.set(current.ref, next);
              }
            });
          });
          const qtyLines: AdminActivityLine[] = adjustments.map(entry => {
            const before = stock.find(s => s.itemId === entry.itemId && s.locationId === entry.locationId && s.source !== 'PO');
            const bin = entry.subLocationDetail ?? before?.subLocationDetail;
            const qtyText = `${binTextOf(entry.locationId, bin)} ${Number(before?.quantity || 0).toLocaleString()} → ${entry.quantity.toLocaleString()}`;
            const binText = before && entry.subLocationDetail !== undefined && (before.subLocationDetail || '').toUpperCase() !== (entry.subLocationDetail || '').toUpperCase()
              ? ` (bin was ${binTextOf(entry.locationId, before.subLocationDetail)})` : '';
            return { itemId: entry.itemId, text: `Quantity ${qtyText}${binText}` };
          });
          if (qtyLines.length) void recordActivity(firestoreDb, { kind: 'quantity', title: `Updated ${qtyLines.length} ${qtyLines.length === 1 ? 'quantity' : 'quantities'}`, lines: qtyLines });
          showToast('Audit adjustments applied.', 'success');
        } else if (mode === 'MOVE') {
          // Resolve legacy stock document IDs once, then read EVERY affected
          // record inside one transaction. The Firestore transaction retries if
          // another transfer/receipt changes a quantity before commit.
          const transfers = (payload as Array<{ itemId: string; from: string; to: string; qty: number; subLocationDetail?: string }>).map(t => {
            const itemId = (t.itemId || '').toUpperCase().trim();
            const from = (t.from || '').toLowerCase().trim();
            const to = (t.to || '').toLowerCase().trim();
            const qty = Number(t.qty);
            if (!itemId || !from || !to || from === to || !Number.isSafeInteger(qty) || qty <= 0) {
              throw new Error('Each transfer needs a valid SKU, two different locations, and a positive whole-number quantity.');
            }
            return { itemId, from, to, qty, subLocationDetail: (t.subLocationDetail || '').trim() };
          });
          if (!transfers.length) throw new Error('No transfers were provided.');
          const keyOf = (itemId: string, locationId: string) => JSON.stringify([itemId, locationId]);
          const locationsByKey = new Map<string, { itemId: string; locationId: string }>();
          transfers.forEach(t => {
            locationsByKey.set(keyOf(t.itemId, t.from), { itemId: t.itemId, locationId: t.from });
            locationsByKey.set(keyOf(t.itemId, t.to), { itemId: t.itemId, locationId: t.to });
          });
          if (locationsByKey.size > 200) throw new Error('Please transfer fewer items at once.');
          const keys = [...locationsByKey.keys()];
          const locationsToRead = [...locationsByKey.values()];
          const matches = await Promise.all(locationsToRead.map(({ itemId, locationId }) =>
            getDocs(query(collection(firestoreDb, 'stock'),
              where('itemId', '==', itemId), where('locationId', '==', locationId)))
          ));
          if (matches.some(result => result.size > 1)) {
            throw new Error('Duplicate stock records detected; reconcile them before transferring.');
          }
          const refs = locationsToRead.map(({ itemId, locationId }, index) =>
            matches[index].docs[0]?.ref || doc(firestoreDb, 'stock', `${itemId}_${locationId}`)
          );
          await runTransaction(firestoreDb, async tx => {
            const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
            const states = new Map(keys.map((key, index) => {
              const snap = snapshots[index];
              const existing = snap.exists() ? snap.data() as Stock : null;
              const quantity = existing ? Number(existing.quantity) : 0;
              if (!Number.isSafeInteger(quantity) || quantity < 0) {
                throw new Error('Invalid stock quantity; reconcile before transferring.');
              }
              return [key, { ref: refs[index], existing, quantity }] as const;
            }));
            const outgoing = new Map<string, number>();
            const incoming = new Map<string, number>();
            const incomingDetail = new Map<string, string>();
            transfers.forEach(t => {
              const source = keyOf(t.itemId, t.from);
              const dest = keyOf(t.itemId, t.to);
              outgoing.set(source, (outgoing.get(source) || 0) + t.qty);
              incoming.set(dest, (incoming.get(dest) || 0) + t.qty);
              if (t.subLocationDetail) incomingDetail.set(dest, t.subLocationDetail);
            });
            keys.forEach(key => {
              const current = states.get(key)!;
              if ((outgoing.get(key) || 0) > current.quantity) {
                const loc = locationsByKey.get(key)!;
                throw new Error(`Insufficient stock at ${loc.locationId} for ${loc.itemId}.`);
              }
            });
            keys.forEach(key => {
              const state = states.get(key)!;
              const nextQty = state.quantity - (outgoing.get(key) || 0) + (incoming.get(key) || 0);
              if (nextQty === state.quantity && !incomingDetail.has(key)) return;
              if (nextQty === 0) {
                if (state.existing) tx.delete(state.ref);
              } else if (state.existing) {
                const detail = incomingDetail.get(key);
                tx.update(state.ref, detail
                  ? { quantity: nextQty, subLocationDetail: detail }
                  : { quantity: nextQty });
              } else {
                const loc = locationsByKey.get(key)!;
                tx.set(state.ref, sanitizeStockItem({
                  itemId: loc.itemId, locationId: loc.locationId, quantity: nextQty,
                  source: 'OH', subLocationDetail: incomingDetail.get(key) || DEFAULT_BIN,
                  dateReceived: effectiveDate || '',
                } as Stock));
              }
            });
          });
          const moveLines: AdminActivityLine[] = transfers.map(t => ({
            itemId: t.itemId,
            text: `Moved ${t.qty.toLocaleString()} ${locationNameOf(t.from)} → ${binTextOf(t.to, t.subLocationDetail)}`,
          }));
          if (moveLines.length) void recordActivity(firestoreDb, { kind: 'move', title: `Moved ${moveLines.length} ${moveLines.length === 1 ? 'part' : 'parts'} (Inventory management)`, lines: moveLines });
          showToast('Transfers completed.', 'success');
        }
      } catch (err: any) {
        console.error(err);
        showToast(err?.message || 'Inventory management failed.', 'error');
        throw err;
      }
    },
    [firestoreDb, stock, items, showToast, binTextOf, locationNameOf],
  );

  // Employees submit a pending session. Only the privileged approval path changes stock.
  const handleCycleCountPost = useCallback(async (payload: CycleCountPostPayload, options: { quiet?: boolean } = {}) => {
    const locationId = (payload.locationId || '').toLowerCase().trim();
    if (!locationId) throw new Error('Location is required.');
    if (!payload.lines?.length || payload.lines.length > 400) throw new Error('A count must contain 1–400 lines.');
    const unique = new Set<string>();
    const lines = payload.lines.map(line => {
      const itemId = (line.itemId || '').trim().toUpperCase();
      const countedQty = Number(line.countedQty);
      if (!itemId || unique.has(itemId) || !Number.isSafeInteger(countedQty) || countedQty < 0) {
        throw new Error('Invalid or duplicate count line.');
      }
      unique.add(itemId);
      return { itemId, countedQty, bookQty: Number(line.bookQty) || 0,
        variance: countedQty - (Number(line.bookQty) || 0),
        ...(line.subLocationDetail ? { subLocationDetail: line.subLocationDetail } : {}) };
    });
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in before submitting a count.');
    const sessionRef = doc(collection(firestoreDb, 'cycleCounts'));
    const now = new Date().toISOString();
    const session: CycleCountSession = {
      id: sessionRef.id, locationId, startedAt: payload.startedAt || now,
      completedAt: now, countedBy: user.email || user.uid,
      blindMode: Boolean(payload.blindMode), note: payload.note || '',
      lines, posted: false, status: 'pending',
    };
    await setDoc(sessionRef, session);
    if (!options.quiet) showToast('Cycle count submitted for approval. No stock changed.', 'success');
    return { varianceCount: lines.filter(l => l.variance !== 0).length, sessionId: session.id };
  }, [firestoreDb, showToast]);

  const handleReviewCycleCount = useCallback(async (sessionId: string, approve: boolean) => {
    const reviewer = auth.currentUser;
    if (!reviewer || (await reviewer.getIdTokenResult(true)).claims.admin !== true) {
      throw new Error('Only an administrator can review cycle counts.');
    }
    const sessionRef = doc(firestoreDb, 'cycleCounts', sessionId);
    // Determine existing stock records, including legacy document IDs, before the
    // transaction. Read and validate the records AGAIN inside the transaction.
    const existingSession = await getDoc(sessionRef);
    if (!existingSession.exists() || existingSession.data().status !== 'pending') {
      throw new Error('This count has already been reviewed.');
    }
    const submitted = existingSession.data() as CycleCountSession;
    const sourceEntries = await Promise.all(submitted.lines.map(line =>
      getDocs(query(collection(firestoreDb, 'stock'),
        where('itemId', '==', line.itemId), where('locationId', '==', submitted.locationId)))
    ));
    if (sourceEntries.some(snapshot => snapshot.size > 1)) {
      throw new Error('Duplicate stock records detected. Reconcile before approving.');
    }
    const now = new Date().toISOString();
    await runTransaction(firestoreDb, async tx => {
      const sessionDoc = await tx.get(sessionRef);
      if (!sessionDoc.exists() || sessionDoc.data().status !== 'pending') {
        throw new Error('Count already reviewed. Refresh the approval list.');
      }
      const currentSession = sessionDoc.data() as CycleCountSession;
      assertCountUnchanged(submitted, currentSession);
      const stockRefs = submitted.lines.map((line, index) =>
        sourceEntries[index].docs[0]?.ref ||
          doc(firestoreDb, 'stock', `${line.itemId}_${submitted.locationId}`));
      const stockDocs = await Promise.all(stockRefs.map(ref => tx.get(ref)));
      if (approve) {
        submitted.lines.forEach((line, index) => {
          const current = stockDocs[index];
          const existing = current.exists() ? current.data() as Stock : null;
          const currentQty = existing ? Number(existing.quantity) : 0;
          if (!Number.isFinite(currentQty) || currentQty !== line.bookQty) {
            throw new Error(`Quantity changed for ${line.itemId}. Recount or resubmit before approval.`);
          }
          if (!Number.isSafeInteger(line.countedQty) || line.countedQty < 0) {
            throw new Error(`Invalid count for ${line.itemId}.`);
          }
          if (line.countedQty === 0) {
            if (current.exists()) tx.delete(current.ref);
          } else {
            const updated = sanitizeStockItem({
              itemId: line.itemId, locationId: submitted.locationId,
              quantity: line.countedQty, source: existing?.source || 'OH',
              subLocationDetail: line.subLocationDetail || existing?.subLocationDetail || DEFAULT_BIN,
              locationBarcode: existing?.locationBarcode || '', poNumber: existing?.poNumber || '',
              dateReceived: existing?.dateReceived || now.slice(0, 10),
            } as Stock);
            tx.set(current.ref, updated);
          }
        });
      }
      tx.update(sessionRef, { status: approve ? 'approved' : 'rejected',
        posted: approve, reviewedAt: now, reviewedBy: reviewer.email || reviewer.uid,
        // What each part looked like before, so an approved count can be undone.
        ...(approve ? { before: stockDocs.map(d => stockBefore(d.exists() ? d.data() as Stock : null)) } : {}) });
    });
    showToast(approve ? 'Cycle count approved and inventory updated.' : 'Cycle count rejected.', 'success');
  }, [firestoreDb, showToast]);

  /**
   * Undoes an approved count (admins): every part goes back to what it was before approval. Refuses,
   * changing nothing, if any part's quantity has changed since. A count sheet behind it goes back to
   * "Sheets to enter" so it can be entered again.
   */
  const handleUndoCycleCount = useCallback(async (sessionId: string, reason: string): Promise<string> => {
    const reviewer = auth.currentUser;
    if (!reviewer || (await reviewer.getIdTokenResult(true)).claims.admin !== true) {
      throw new Error('Only an administrator can undo a count.');
    }
    const sessionRef = doc(firestoreDb, 'cycleCounts', sessionId);
    const existing = await getDoc(sessionRef);
    if (existing.exists() && existing.data().status === 'pending') throw new Error('This count is still waiting for approval. Reject it under Awaiting approval instead; inventory has not been changed.');
    if (!existing.exists() || existing.data().status !== 'approved') throw new Error('Only an approved count can be undone.');
    const session = existing.data() as CycleCountSession;
    const sourceEntries = await Promise.all(session.lines.map(line =>
      getDocs(query(collection(firestoreDb, 'stock'), where('itemId', '==', line.itemId), where('locationId', '==', session.locationId)))));
    if (sourceEntries.some(snapshot => snapshot.size > 1)) throw new Error('Duplicate stock records detected. Reconcile before undoing.');
    const sheetSnap = await getDocs(query(collection(firestoreDb, 'countSheets'), where('sessionId', '==', sessionId)));
    const now = new Date().toISOString();
    await runTransaction(firestoreDb, async tx => {
      const fresh = await tx.get(sessionRef);
      if (!fresh.exists() || fresh.data().status !== 'approved') throw new Error('This count was already undone or changed. Refresh and try again.');
      const stockRefs = session.lines.map((line, index) =>
        sourceEntries[index].docs[0]?.ref || doc(firestoreDb, 'stock', `${line.itemId}_${session.locationId}`));
      const stockDocs = await Promise.all(stockRefs.map(ref => tx.get(ref)));
      const plan = planCountUndo(session.lines, stockDocs.map(d => (d.exists() ? d.data() as Stock : null)), session.before);
      if (plan.changed.length) {
        const list = plan.changed.slice(0, 8).map(c => `${c.itemId} (counted ${c.countedQty.toLocaleString()}, now ${c.nowQty.toLocaleString()})`).join(', ');
        throw new Error(`Nothing was undone: ${plan.changed.length === 1 ? 'this part has' : `${plan.changed.length} parts have`} changed since the count was approved: ${list}${plan.changed.length > 8 ? ', …' : ''}. Fix ${plan.changed.length === 1 ? 'it' : 'them'} with a new count or in Inventory management instead.`);
      }
      plan.writes.forEach(write => {
        const ref = stockRefs[write.index];
        if (write.action === 'delete') tx.delete(ref);
        if (write.action === 'set') {
          tx.set(ref, sanitizeStockItem({ itemId: session.lines[write.index].itemId, locationId: session.locationId, ...write.data } as Stock));
        }
      });
      tx.update(sessionRef, { status: 'reversed', posted: false, reversedAt: now, reversedBy: reviewer.email || reviewer.uid, reverseReason: reason });
      sheetSnap.docs.forEach(sheet => tx.update(sheet.ref, {
        status: 'printed', reopenedAt: now, reopenedBy: reviewer.email || reviewer.uid,
        enteredAt: deleteField(), enteredBy: deleteField(), countedBy: deleteField(), sessionId: deleteField(),
      }));
    });
    const locName = locations.find(l => l.id === session.locationId)?.name || session.locationId;
    const sheetIds = sheetSnap.docs.map(d => d.id);
    void recordActivity(firestoreDb, {
      kind: 'tools',
      title: `Undid a count of ${session.lines.length} ${session.lines.length === 1 ? 'part' : 'parts'} at ${locName}${sheetIds.length ? ` (sheet ${sheetIds.join(', ')})` : ''}`,
      lines: [
        ...(reason ? [{ text: `Reason: ${reason}` }] : []),
        ...session.lines.map(line => ({ itemId: line.itemId, text: `${line.itemId}: ${line.countedQty.toLocaleString()} back to ${line.bookQty.toLocaleString()}` })),
      ],
    });
    const message = `Count undone. ${session.lines.length} ${session.lines.length === 1 ? 'part is' : 'parts are'} back to what ${session.lines.length === 1 ? 'it was' : 'they were'} before.${sheetIds.length ? ` Sheet ${sheetIds.join(', ')} is back under Sheets to enter.` : ''}`;
    showToast(message, 'success');
    return message;
  }, [firestoreDb, locations, showToast]);

  /** Voids a printed count sheet that won't be counted (admins). Inventory is not touched. */
  const handleVoidCountSheet = useCallback(async (sheet: CountSheet, reason: string) => {
    const ref = doc(firestoreDb, 'countSheets', sheet.id);
    await runTransaction(firestoreDb, async tx => {
      const fresh = await tx.get(ref);
      if (!fresh.exists() || fresh.data().status !== 'printed') throw new Error(`Sheet ${sheet.id} is no longer waiting to be entered.`);
      tx.update(ref, { status: 'voided', voidedAt: new Date().toISOString(), voidedBy: auth.currentUser?.email || '', voidReason: reason });
    });
    void recordActivity(firestoreDb, {
      kind: 'tools',
      title: `Voided count sheet ${sheet.id}`,
      lines: [{ text: `${sheet.id}: ${sheet.locationName}${sheetCategoryLabel(sheet) ? ` · ${sheetCategoryLabel(sheet)}` : ''}, ${sheet.lines.length} parts${reason ? ` · Reason: ${reason}` : ''}` }],
    });
    showToast(`Sheet ${sheet.id} voided.`, 'success');
  }, [firestoreDb, showToast]);

  /** Saves printed count sheets so entry later shows exactly what was on paper. */
  /**
   * Saves printed count sheets with numbered IDs: location code, MMDDYY, then that day's sheet number
   * for the location (e.g. J-121426-01). A counter per prefix in `countSheetCounters` keeps the
   * numbers unique even when two people print at once.
   */
  const handleCreateCountSheets = useCallback(async (sheets: CountSheet[]): Promise<CountSheet[]> => {
    const saved = await runTransaction(firestoreDb, async transaction => {
      const prefixes = Array.from(new Set(sheets.map(sheet => sheetIdPrefix(locationCode(sheet.locationName), new Date(sheet.printedAt)))));
      const last = new Map<string, number>();
      for (const prefix of prefixes) {
        const counter = await transaction.get(doc(firestoreDb, 'countSheetCounters', prefix));
        last.set(prefix, Number(counter.data()?.last) || 0);
      }
      const numbered = sheets.map(sheet => {
        const prefix = sheetIdPrefix(locationCode(sheet.locationName), new Date(sheet.printedAt));
        const next = (last.get(prefix) || 0) + 1;
        last.set(prefix, next);
        return { ...sheet, id: sheetIdFor(prefix, next) };
      });
      last.forEach((value, prefix) => transaction.set(doc(firestoreDb, 'countSheetCounters', prefix), { last: value }));
      numbered.forEach(sheet => transaction.set(doc(firestoreDb, 'countSheets', sheet.id), sheet));
      return numbered;
    });
    void recordActivity(firestoreDb, {
      kind: 'tools',
      title: `Printed ${saved.length} count ${saved.length === 1 ? 'sheet' : 'sheets'}`,
      lines: saved.map(sheet => {
        const categories = sheetCategoryLabel(sheet);
        return { text: `${sheet.id}: ${sheet.locationName}${categories ? ` · ${categories}` : ''}${sheet.bins.length ? ` (${sheet.bins.length} bins)` : ''}, ${sheet.lines.length} parts` };
      }),
    });
    return saved;
  }, [firestoreDb]);

  /**
   * Enters a returned count sheet and approves it in one step (admins). Goes through the normal
   * cycle count path, so approval still refuses parts whose stock changed since the sheet was printed.
   */
  const handleEnterCountSheet = useCallback(async (
    sheet: CountSheet,
    entries: { itemId: string; bin: string; countedQty: number }[],
    countedBy: string,
  ): Promise<{ approved: boolean; message: string }> => {
    if (entries.length === 0) throw new Error('Enter at least one count.');
    const onSheet = new Map(sheet.lines.map(line => [line.itemId, line]));
    const lines = entries.map(entry => {
      const printed = onSheet.get(entry.itemId);
      const bookQty = printed ? printed.bookQty
        : Number(stock.find(s => s.itemId === entry.itemId && s.locationId === sheet.locationId && s.source !== 'PO')?.quantity || 0);
      return { itemId: entry.itemId, countedQty: entry.countedQty, bookQty, variance: entry.countedQty - bookQty, subLocationDetail: entry.bin || DEFAULT_BIN };
    });
    const { sessionId } = await handleCycleCountPost({
      locationId: sheet.locationId,
      startedAt: sheet.printedAt,
      blindMode: true,
      note: `Count sheet ${sheet.id} · counted by ${countedBy}`,
      lines,
    }, { quiet: true });
    await setDoc(doc(firestoreDb, 'countSheets', sheet.id), {
      status: 'entered', enteredAt: new Date().toISOString(), enteredBy: auth.currentUser?.email || '', countedBy, sessionId,
    }, { merge: true });
    try {
      await handleReviewCycleCount(sessionId, true);
      return { approved: true, message: `Sheet ${sheet.id} entered and approved. Inventory updated for ${lines.length} ${lines.length === 1 ? 'part' : 'parts'}.` };
    } catch (error) {
      return {
        approved: false,
        message: `Sheet ${sheet.id} was saved but not approved: ${error instanceof Error ? error.message : 'approval failed'} It is waiting under Awaiting approval.`,
      };
    }
  }, [firestoreDb, stock, handleCycleCountPost, handleReviewCycleCount]);

  const handleUpsertPurchaseOrder = useCallback(
    async (record: PurchaseOrderRecord) => {
      const today = new Date().toISOString().split('T')[0];
      const sanitized = sanitizePurchaseOrderRecord({ ...record, updatedDate: today });

      if (!sanitized.poNumber) {
        throw new Error('PO number is required.');
      }

      const ref = doc(firestoreDb, 'purchaseOrders', sanitized.poNumber);
      const existingSnap = await getDoc(ref);
      const existing = existingSnap.exists() ? sanitizePurchaseOrderRecord(existingSnap.data() as PurchaseOrderRecord) : null;

      const merged = sanitizePurchaseOrderRecord({
        poNumber: sanitized.poNumber,
        vendor: sanitized.vendor,
        notes: sanitized.notes,
        arrivalDates: [...(existing?.arrivalDates || []), ...(sanitized.arrivalDates || [])],
        itemIds: [...(existing?.itemIds || []), ...(sanitized.itemIds || [])],
        createdDate: existing?.createdDate || sanitized.createdDate || today,
        updatedDate: today,
      });

      await setDoc(ref, merged, { merge: false });
      showToast(`PO ${merged.poNumber} saved.`, 'success');
      return merged;
    },
    [firestoreDb, showToast],
  );

  const openInventoryManagement = useCallback(
    (
      mode: 'ADD' | 'EDIT' | 'AUDIT' | 'MOVE',
      options?: { categories?: string[]; locations?: string[]; itemIds?: string[] },
    ) => {
      setInventoryMgmtMode(mode === 'ADD' ? 'ADD' : 'EDIT');
      setInventoryMgmtFilters({ categories: options?.categories, locations: options?.locations });
      setInventoryMgmtItemIds(options?.itemIds || []);
      setInventoryMgmtOpen(true);
      setCurrentView('inventory-management');
    },
    [],
  );

  const handleAddLocationRecord = useCallback(
    async ({ id, name, prompt }: { id: string; name: string; prompt: string }) => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error('Location name required.');
      const canonicalId = (id || trimmedName)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (!canonicalId) throw new Error('Location ID invalid.');
      const ref = doc(firestoreDb, 'locations', canonicalId);
      const payload = { name: trimmedName.toUpperCase(), subLocationPrompt: prompt.trim(), subLocations: [] as string[] };
      await setDoc(ref, payload, { merge: false });
      const nextLocations = locations.some(loc => loc.id === canonicalId)
        ? locations.map(loc => (loc.id === canonicalId ? { ...loc, ...payload, id: canonicalId } : loc))
        : [...locations, { id: canonicalId, ...payload }];
      setLocations(nextLocations);
      await saveLocationOrder(nextLocations.map(loc => loc.id));
void recordActivity(firestoreDb, { kind: 'locations', title: `Added location ${payload.name}`, lines: [] });
      showToast(`Location ${payload.name} added.`, 'success');
    },
    [firestoreDb, showToast, locations, saveLocationOrder],
  );

  const handleUpdateLocationRecord = useCallback(
    async ({ id, name, prompt }: { id: string; name: string; prompt: string }) => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error('Location name required.');
      const ref = doc(firestoreDb, 'locations', id);
      await updateDoc(ref, { name: trimmedName.toUpperCase(), subLocationPrompt: prompt.trim() });
      setLocations(prev => prev.map(loc => (loc.id === id ? { ...loc, name: trimmedName.toUpperCase(), subLocationPrompt: prompt.trim() } : loc)));
void recordActivity(firestoreDb, { kind: 'locations', title: `Updated location ${trimmedName.toUpperCase()}`, lines: [] });
      showToast(`Location ${trimmedName.toUpperCase()} updated.`, 'success');
    },
    [firestoreDb, showToast],
  );

  const handleDeleteLocationRecord = useCallback(
    async (id: string) => {
      const hasStock = stock.some(entry => entry.locationId === id);
      if (hasStock && !window.confirm('This location has inventory assigned. Remove anyway?')) return;
      await deleteDoc(doc(firestoreDb, 'locations', id));
      const nextLocations = locations.filter(loc => loc.id !== id);
      setLocations(nextLocations);
      await saveLocationOrder(nextLocations.map(loc => loc.id));
void recordActivity(firestoreDb, { kind: 'locations', title: `Removed location ${locationNameOf(id)}`, lines: [] });
      showToast('Location removed.', 'success');
    },
    [firestoreDb, showToast, stock, locations, saveLocationOrder, locationNameOf],
  );

  const handleReorderLocationRecord = useCallback(
    async (locationId: string, direction: -1 | 1) => {
      const currentIndex = locations.findIndex(loc => loc.id === locationId);
      if (currentIndex === -1) return;
      const targetIndex = currentIndex + direction;
      if (targetIndex < 0 || targetIndex >= locations.length) return;

      const nextLocations = [...locations];
      [nextLocations[currentIndex], nextLocations[targetIndex]] = [nextLocations[targetIndex], nextLocations[currentIndex]];
      setLocations(nextLocations);
      await saveLocationOrder(nextLocations.map(loc => loc.id));
      showToast('Location order updated.', 'success');
    },
    [locations, saveLocationOrder, showToast],
  );

  const handleAddSubLocation = useCallback(
    async (locationId: string, subLocationName: string) => {
      const trimmed = subLocationName.trim().toUpperCase();
      if (!trimmed) throw new Error('Sub-location name required.');
      const ref = doc(firestoreDb, 'locations', locationId);
      await updateDoc(ref, { subLocations: arrayUnion(trimmed) });
      setLocations(prev =>
        prev.map(loc =>
          loc.id === locationId
            ? { ...loc, subLocations: Array.from(new Set([...(loc.subLocations || []), trimmed])) }
            : loc,
        ),
      );
void recordActivity(firestoreDb, { kind: 'locations', title: `Added bin ${binTextOf(locationId, trimmed)}`, lines: [] });
      showToast(`Sub-location ${trimmed} added.`, 'success');
    },
    [firestoreDb, showToast, binTextOf],
  );

  const handleRemoveSubLocation = useCallback(
    async (locationId: string, subLocationName: string) => {
      const trimmed = subLocationName.trim().toUpperCase();
      if (!trimmed) return;
      const ref = doc(firestoreDb, 'locations', locationId);
      await updateDoc(ref, { subLocations: arrayRemove(trimmed) });
      setLocations(prev =>
        prev.map(loc =>
          loc.id === locationId
            ? { ...loc, subLocations: (loc.subLocations || []).filter(s => s !== trimmed) }
            : loc,
        ),
      );
void recordActivity(firestoreDb, { kind: 'locations', title: `Removed bin ${binTextOf(locationId, trimmed)}`, lines: [] });
      showToast(`Removed ${trimmed}.`, 'success');
    },
    [firestoreDb, showToast, binTextOf],
  );

  // Sage check: last upload + how Sage bin prefixes map to app locations.
  const [sageSettings, setSageSettings] = useState<SageImportSettings>({});
  // Categories / Locations open as overview pages; "list" shows the grouped parts list instead.
  const [browseAsList, setBrowseAsList] = useState(false);
  // Parts picked on Sage check to count; cleared when leaving the count page.
  const [countPreset, setCountPreset] = useState<{ itemIds: string[]; locationId?: string } | undefined>();
  useEffect(() => {
    if (currentView !== 'cycle-count') setCountPreset(undefined);
  }, [currentView]);
  useEffect(() => onSnapshot(
    doc(firestoreDb, 'settings', 'sageImport'),
    snapshot => setSageSettings((snapshot.data() as SageImportSettings) || {}),
    error => console.error('Could not load Sage import settings', error),
  ), [firestoreDb]);

  const handleSageImport = useCallback(
    async ({ plan, fileName, asOf, setBins = false, addMissing = false, seedStock = false }: { plan: SageImportPlan; fileName: string; asOf: string; setBins?: boolean; addMissing?: boolean; seedStock?: boolean }) => {
      // 1. New main locations, created together with their bins.
      const addsByLocation = new Map(plan.addSubLocations.map(entry => [entry.locationId, entry.names]));
      for (const loc of plan.newLocations) {
        await setDoc(doc(firestoreDb, 'locations', loc.id), {
          name: loc.name,
          subLocationPrompt: 'Bin',
          subLocations: addsByLocation.get(loc.id) || [],
        }, { merge: true });
      }
      // 2. New bins on existing locations (merge, so a location that only existed as a default is saved too).
      for (const entry of plan.addSubLocations) {
        if (plan.newLocations.some(loc => loc.id === entry.locationId)) continue;
        const current = locations.find(loc => loc.id === entry.locationId);
        await setDoc(doc(firestoreDb, 'locations', entry.locationId), {
          ...(current ? { name: current.name } : {}),
          subLocations: arrayUnion(...entry.names),
        }, { merge: true });
      }
      // 3. Sage numbers on each product, in batches.
      for (let start = 0; start < plan.itemUpdates.length; start += 400) {
        const batch = writeBatch(firestoreDb);
        plan.itemUpdates.slice(start, start + 400).forEach(update => {
          batch.set(doc(firestoreDb, 'inventory', update.itemId), {
            sageQty: update.sageQty,
            ...(update.sageOnPO === null ? {} : { sageOnPO: update.sageOnPO }),
            sageBins: update.sageBins,
            sageAsOf: asOf,
          }, { merge: true });
        });
        await batch.commit();
      }
      // 3b. Optionally set each part's bin from Sage's primary bin.
      if (setBins && plan.binUpdates.length > 0) {
        for (let start = 0; start < plan.binUpdates.length; start += 400) {
          const batch = writeBatch(firestoreDb);
          plan.binUpdates.slice(start, start + 400).forEach(update => {
            batch.set(doc(firestoreDb, 'stock', update.docId), { subLocationDetail: update.to }, { merge: true });
          });
          await batch.commit();
        }
      }
      // 3c. Optionally create the parts the app doesn't have yet (and their Sage stock).
      const newParts = addMissing ? planNewParts(plan.notInApp, plan.prefixMap) : [];
      for (let start = 0; start < newParts.length; start += 200) {
        const batch = writeBatch(firestoreDb);
        newParts.slice(start, start + 200).forEach(part => {
          const item = sanitizeInventoryItem({
            id: part.itemId,
            name: part.description,
            description: part.description,
            category: '',
            sageQty: part.sageQty,
            sageAsOf: asOf,
            ...(part.sageOnPO === null ? {} : { sageOnPO: part.sageOnPO }),
            sageBins: part.sageBins,
          } as InventoryItem);
          batch.set(doc(firestoreDb, 'inventory', item.id), item, { merge: true });
          if (seedStock && part.stock) {
            const record = sanitizeStockItem({
              itemId: item.id,
              locationId: part.stock.locationId,
              quantity: part.stock.quantity,
              source: 'OH',
              subLocationDetail: part.stock.bin,
            });
            batch.set(doc(firestoreDb, 'stock', record.docId!), record);
          }
        });
        await batch.commit();
      }
      // 4. Remember the prefix choices and what this upload contained.
      const lastImport: NonNullable<SageImportSettings['lastImport']> = {
        fileName,
        importedAt: new Date().toISOString(),
        asOf,
        partCount: plan.itemUpdates.length + plan.notInApp.length,
        notInApp: (addMissing ? [] : plan.notInApp).slice(0, 500).map(line => ({ itemId: line.itemId, description: line.description, qtyOnHand: line.qtyOnHand })),
      };
      await setDoc(doc(firestoreDb, 'settings', 'sageImport'), {
        prefixMap: { ...(sageSettings.prefixMap || {}), ...plan.prefixMap },
        lastImport,
      }, { merge: true });

      const nextLocations = [
        ...locations.map(loc => {
          const names = addsByLocation.get(loc.id);
          return names ? { ...loc, subLocations: Array.from(new Set([...(loc.subLocations || []), ...names])) } : loc;
        }),
        ...plan.newLocations.map(loc => ({ id: loc.id, name: loc.name, subLocationPrompt: 'Bin', subLocations: addsByLocation.get(loc.id) || [] })),
      ];
      setLocations(nextLocations);
      if (plan.newLocations.length > 0) await saveLocationOrder(nextLocations.map(loc => loc.id));
      const binCount = plan.addSubLocations.reduce((sum, entry) => sum + entry.names.length, 0);
      const sageLines: AdminActivityLine[] = [
        { text: `${plan.itemUpdates.length} parts compared${binCount ? `, ${binCount} bins added` : ''}${plan.newLocations.length ? `, new locations ${plan.newLocations.map(loc => loc.name).join(', ')}` : ''}${setBins && plan.binUpdates.length ? `, ${plan.binUpdates.length} part bins set from Sage` : ''}` },
        ...(setBins ? plan.binUpdates.map(u => ({ itemId: u.itemId, text: `Bin set from Sage: ${binTextOf(u.locationId, u.from)} → ${binTextOf(u.locationId, u.to)}` })) : []),
        ...newParts.map(part => ({ itemId: part.itemId, text: `Added from Sage file${part.stock && seedStock ? ` with ${part.stock.quantity.toLocaleString()} at ${binTextOf(part.stock.locationId, part.stock.bin)}` : ''}` })),
      ];
      void recordActivity(firestoreDb, { kind: 'sage', title: `Sage upload: ${fileName}${newParts.length ? `, ${newParts.length} new parts` : ''}`, lines: sageLines });
      showToast(`Sage numbers saved for ${plan.itemUpdates.length} parts${binCount ? `, ${binCount} bins added` : ''}${setBins && plan.binUpdates.length ? `, ${plan.binUpdates.length} part bins set` : ''}${newParts.length ? `, ${newParts.length} new parts added` : ''}${plan.newLocations.length ? `, ${plan.newLocations.length} new locations` : ''}.`, 'success');
    },
    [firestoreDb, locations, sageSettings.prefixMap, saveLocationOrder, showToast, binTextOf],
  );

  /** Switches the app's main locations to Sage's: creates, renames, and folds old locations into new ones. */
  const handleLocationSwitch = useCallback(
    async (plan: LocationSwitchPlan) => {
      const touched = new Set([...plan.merge.flatMap(m => [m.fromId, m.toId])]);
      const pending = await getDocs(query(collection(firestoreDb, 'cycleCounts'), where('status', '==', 'pending')));
      const blocking = pending.docs.filter(d => touched.has(String(d.data().locationId)));
      if (blocking.length > 0) {
        throw new Error(`${blocking.length} cycle ${blocking.length === 1 ? 'count is' : 'counts are'} waiting for approval at a location being merged. Approve or reject ${blocking.length === 1 ? 'it' : 'them'} first, then try again.`);
      }

      for (const loc of plan.create) {
        await setDoc(doc(firestoreDb, 'locations', loc.id), { name: loc.name, subLocationPrompt: 'Bin', subLocations: plan.subLocations[loc.id] || [] }, { merge: true });
      }
      for (const r of plan.rename) {
        await setDoc(doc(firestoreDb, 'locations', r.id), { name: r.to }, { merge: true });
      }

      // Stock: write the combined record, then remove the old one. Batches keep each part's pair together.
      let batch = writeBatch(firestoreDb);
      let ops = 0;
      const flush = async () => { if (ops > 0) { await batch.commit(); batch = writeBatch(firestoreDb); ops = 0; } };
      for (const move of plan.stockMoves) {
        if (ops >= 400) await flush();
        if (move.source === 'PO') {
          batch.set(doc(firestoreDb, 'stock', move.fromDocId), { locationId: move.toLocationId }, { merge: true });
          ops += 1;
          continue;
        }
        batch.set(doc(firestoreDb, 'stock', move.toDocId), {
          itemId: move.itemId,
          locationId: move.toLocationId,
          quantity: move.quantity,
          source: 'OH',
          subLocationDetail: move.subLocationDetail,
          docId: move.toDocId,
        }, { merge: true });
        if (move.fromDocId !== move.toDocId) batch.delete(doc(firestoreDb, 'stock', move.fromDocId));
        ops += 2;
      }
      // Every remaining on-hand record without a bin gets DEFAULT.
      for (const entry of plan.defaultBins) {
        if (ops >= 400) await flush();
        batch.set(doc(firestoreDb, 'stock', entry.docId), { subLocationDetail: DEFAULT_BIN }, { merge: true });
        ops += 1;
      }
      await flush();

      for (const [locationId, names] of Object.entries(plan.subLocations)) {
        if (plan.create.some(loc => loc.id === locationId) || names.length === 0) continue;
        await setDoc(doc(firestoreDb, 'locations', locationId), { subLocations: arrayUnion(...names) }, { merge: true });
      }
      for (const m of plan.merge) await deleteDoc(doc(firestoreDb, 'locations', m.fromId));
      await saveLocationOrder(plan.order);

      setLocations(prev => {
        const merged = new Set(plan.merge.map(m => m.fromId));
        const next = new Map<string, Location>(prev.filter(loc => !merged.has(loc.id)).map(loc => [loc.id, loc]));
        plan.create.forEach(loc => next.set(loc.id, { id: loc.id, name: loc.name, subLocationPrompt: 'Bin', subLocations: [] }));
        plan.rename.forEach(r => { const loc = next.get(r.id); if (loc) next.set(r.id, { ...loc, name: r.to }); });
        Object.entries(plan.subLocations).forEach(([id, names]) => {
          const loc = next.get(id);
          if (loc) next.set(id, { ...loc, subLocations: Array.from(new Set([...(loc.subLocations || []), ...names])) });
        });
        return plan.order.map(id => next.get(id)).filter((loc): loc is Location => Boolean(loc));
      });
      void recordActivity(firestoreDb, {
        kind: 'locations',
        title: `Switched locations to Sage: ${plan.rename.length} renamed, ${plan.merge.length} merged, ${plan.create.length} added`,
        lines: [
          ...plan.rename.map(r => ({ text: `Renamed ${r.from} → ${r.to}` })),
          ...plan.merge.map(m => ({ text: `Merged ${m.fromName} into ${m.toName}` })),
          ...(plan.create.length ? [{ text: `Added ${plan.create.map(c => c.name).join(', ')}` }] : []),
          ...(plan.defaultBins.length ? [{ text: `Set DEFAULT on ${plan.defaultBins.length} stock records with no bin` }] : []),
        ],
      });
      showToast(`Locations switched to Sage: ${plan.create.length} added, ${plan.rename.length} renamed, ${plan.merge.length} merged.`, 'success');
    },
    [firestoreDb, saveLocationOrder, showToast],
  );

  const handlePrintLocationLabels = useCallback(
    (locationId: string) => {
      const location = locations.find(loc => loc.id === locationId);
      if (!location) {
        showToast('Location not found.', 'error');
        return;
      }
      const locationStock = stock.filter(entry => entry.locationId === locationId);
      if (locationStock.length === 0) {
        showToast('No inventory at this location.', 'error');
        return;
      }
      const labels: PrintableLabel[] = locationStock.map(entry => {
        const item = items.find(i => i.id === entry.itemId);
        return {
          itemId: entry.itemId,
          description: item?.description || item?.name || entry.itemId,
          locationName: location.name,
          subLocationDetail: entry.subLocationDetail,
        };
      });
      setPrintableLabels(labels);
      showToast(`Prepared ${labels.length} labels for ${location.name}.`, 'success');
    },
    [items, locations, showToast, stock],
  );

  const handleFixInvalidItem = useCallback(
    async (item: InventoryItem) => {
      try {
        const sanitized = sanitizeInventoryItem(item);
        await setDoc(doc(firestoreDb, 'inventory', sanitized.id), sanitized, { merge: true });
        void recordActivity(firestoreDb, { kind: 'tools', title: `Fixed part ${sanitized.id} (Database tools)`, lines: [{ itemId: sanitized.id, text: 'Fixed invalid fields (Database tools)' }] });
        showToast(`Item ${sanitized.id} normalized.`, 'success');
      } catch (err) {
        console.error(err);
        showToast('Failed to fix item.', 'error');
        throw err;
      }
    },
    [firestoreDb, showToast],
  );

  const handleDeleteStockEntry = useCallback(
    async (entry: Stock) => {
      if (!entry.docId) return;
      try {
        await deleteDoc(doc(firestoreDb, 'stock', entry.docId));
        void recordActivity(firestoreDb, { kind: 'tools', title: `Removed a stock record for ${entry.itemId}`, lines: [{ itemId: entry.itemId, text: `Removed stock record ${binTextOf(entry.locationId, entry.subLocationDetail)} (${Number(entry.quantity).toLocaleString()}) in Database tools` }] });
        showToast('Stock record removed.', 'success');
      } catch (err) {
        console.error(err);
        showToast('Failed to remove stock record.', 'error');
        throw err;
      }
    },
    [firestoreDb, showToast, binTextOf],
  );

  const handlePurgeDatabase = useCallback(async () => {
    if (!isAdmin) return;
    const phrase = 'DELETE ALL INVENTORY';
    const typed = window.prompt(
      `This permanently deletes all ${items.length.toLocaleString()} parts and ${stock.length.toLocaleString()} stock records. It cannot be undone.\n\n` +
      `A backup file of everything being deleted will download first.\n\nTo continue, type ${phrase}`,
    );
    if (typed === null) return;
    if (typed.trim() !== phrase) {
      showToast('Nothing was deleted: the words did not match.', 'error');
      return;
    }
    try {
      // Read everything first and download a full backup, so nothing is deleted without a copy.
      const [sSnap, iSnap] = await Promise.all([
        getDocs(collection(firestoreDb, 'stock')),
        getDocs(collection(firestoreDb, 'inventory')),
      ]);
      const backup = new Blob([JSON.stringify({
        exportedAt: new Date().toISOString(),
        inventory: iSnap.docs.map(d => ({ id: d.id, ...d.data() })),
        stock: sSnap.docs.map(d => ({ id: d.id, ...d.data() })),
      }, null, 2)], { type: 'application/json' });
      const backupUrl = URL.createObjectURL(backup);
      const backupLink = document.createElement('a');
      backupLink.href = backupUrl;
      const backupName = `inventory-backup-${new Date().toISOString().slice(0, 10)}.json`;
      backupLink.download = backupName;
      backupLink.click();
      setTimeout(() => URL.revokeObjectURL(backupUrl), 60000);
      if (!window.confirm(`Backup downloaded (${backupName}). Check it saved, then press OK to delete ${iSnap.size.toLocaleString()} parts and ${sSnap.size.toLocaleString()} stock records.`)) {
        showToast('Nothing was deleted.', 'success');
        return;
      }
      const batchLimit = 400;
      let batch = writeBatch(firestoreDb);
      let count = 0;
      const commit = async () => {
        if (count > 0) {
          await batch.commit();
          batch = writeBatch(firestoreDb);
          count = 0;
        }
      };
      for (const d of [...sSnap.docs, ...iSnap.docs]) {
        batch.delete(d.ref);
        count++;
        if (count >= batchLimit) await commit();
      }
      await commit();
      void recordActivity(firestoreDb, { kind: 'tools', title: `Wiped all inventory and stock (${iSnap.size} parts, ${sSnap.size} stock records; backup downloaded first)`, lines: [] });
      showToast('Database wiped. Keep the backup file in a safe place.', 'success');
    } catch (e) {
      console.error(e);
      showToast('Purge failed or stopped partway. Use the backup file to restore anything missing.', 'error');
    }
  }, [showToast, firestoreDb, isAdmin, items.length, stock.length]);

  const handlePurgeLegacyCategoryColors = useCallback(async () => {
    if (!window.confirm('Delete all legacy categoryColors documents?')) return;
    try {
      const batchLimit = 400;
      let batch = writeBatch(firestoreDb);
      let count = 0;
      let deleted = 0;
      const commit = async () => {
        if (count > 0) {
          await batch.commit();
          batch = writeBatch(firestoreDb);
          count = 0;
        }
      };

      const colorsSnap = await getDocs(collection(firestoreDb, 'categoryColors'));
      for (const d of colorsSnap.docs) {
        batch.delete(d.ref);
        count++;
        deleted++;
        if (count >= batchLimit) await commit();
      }
      await commit();
      showToast(deleted > 0 ? `Removed ${deleted} legacy categoryColors docs.` : 'No legacy categoryColors docs found.', 'success');
    } catch (e) {
      console.error(e);
      showToast('Failed to purge legacy categoryColors docs.', 'error');
    }
  }, [showToast, firestoreDb]);

  const clearInventoryFilters = useCallback(() => {
    setFilterCategories([]);
    setFilterLocations([]);
    setFilterLowStock(false);
    setSearchQuery('');
  }, []);

  const toggleSearchBar = useCallback(() => {
    setNavigationCategoryLink(null);
    setNavigationLocationLink(null);
    setCurrentView(current => INVENTORY_LIST_VIEWS.includes(current) ? current : 'all');
    setSearchFocusRequest(request => request + 1);
  }, []);

  // Keep search results visible if the user types while still on a non-list view.
  useEffect(() => {
    if (!searchQuery.trim()) return;
    setCurrentView(current => (INVENTORY_LIST_VIEWS.includes(current) ? current : 'all'));
  }, [searchQuery]);

  const clearNavigationTree = useCallback(() => {
    setNavigationCategoryLink(null);
    setNavigationLocationLink(null);
  }, []);

  const openBarcodeGenerator = useCallback((options?: Partial<BarcodeGeneratorContext>) => {
    setBarcodeGeneratorContext({
      selectedItemIds: options?.selectedItemIds,
      initialPrintType: options?.initialPrintType ?? 'search',
      zIndexClassName: options?.zIndexClassName,
      initialLocationId: options?.initialLocationId,
    });
  }, []);

  const closeBarcodeGenerator = useCallback(() => {
    setBarcodeGeneratorContext(null);
  }, []);

  const handleBarcodeGeneration = useCallback((labels: PrintableLabel[]) => {
    setPrintableLabels(labels);
    setBarcodeGeneratorContext(null);
  }, []);

  const handleDashboardSummaryOpen = useCallback(
    (view: DashboardMetricDetailView) => {
      clearInventoryFilters();
      clearNavigationTree();
      setCurrentView(view);
    },
    [clearInventoryFilters, clearNavigationTree],
  );

  const handleWarehouseDashboardDrilldown = useCallback(
    (locationId: string) => {
      clearNavigationTree();
      setFilterLocations([locationId]);
      setCurrentView('all');
    },
    [clearNavigationTree],
  );

  const handleNavigationViewChange = useCallback(
    (view: ViewType) => {
      if (!confirmLeaveInventoryManagement()) return;
      clearNavigationTree();
      setBrowseAsList(false);
      if (adminViews.has(view) && !isAdmin) {
        showToast('Administrator access required.', 'error');
        return;
      }
      if (view === 'inventory-management') {
        openInventoryManagement('EDIT');
        return;
      }
      setCurrentView(view);
    },
    [clearNavigationTree, isAdmin, showToast, openInventoryManagement, confirmLeaveInventoryManagement],
  );

  const handleCategoryTreeNavigate = useCallback(
    (value: string | null) => {
      if (!confirmLeaveInventoryManagement()) return;
      clearInventoryFilters();
      setNavigationLocationLink(null);
      setNavigationCategoryLink(value);
      setCurrentView('categories');
    },
    [clearInventoryFilters, confirmLeaveInventoryManagement],
  );

  const handleLocationTreeNavigate = useCallback(
    (value: string | null) => {
      if (!confirmLeaveInventoryManagement()) return;
      clearInventoryFilters();
      setNavigationCategoryLink(null);
      setNavigationLocationLink(value);
      setCurrentView('locations');
    },
    [clearInventoryFilters, confirmLeaveInventoryManagement],
  );

  // Browser back/forward: each page visited inside the app gets its own history entry.
  const historySnapshot = useMemo(
    () => ({ emView: currentView, category: navigationCategoryLink, location: navigationLocationLink, filterLocations, filterCategories, list: browseAsList }),
    [currentView, navigationCategoryLink, navigationLocationLink, filterLocations, filterCategories, browseAsList],
  );
  // The search text is saved with each entry (so Back restores it) but typing doesn't add entries.
  const searchForHistory = useRef(searchQuery);
  searchForHistory.current = searchQuery;
  useEffect(() => {
    const current = window.history.state as (typeof historySnapshot & { search?: string }) | null;
    const same = current?.emView !== undefined && JSON.stringify({ ...current, search: undefined }) === JSON.stringify({ ...historySnapshot, search: undefined });
    // After Back/Forward the browser already holds this entry, so nothing is added.
    if (same) return;
    const entry = { ...historySnapshot, search: searchForHistory.current };
    if (!current?.emView) window.history.replaceState(entry, '');
    else window.history.pushState(entry, '');
  }, [historySnapshot]);
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const target = event.state as (typeof historySnapshot & { search?: string }) | null;
      if (!target?.emView) return;
      if (!confirmLeaveInventoryManagement()) {
        // Stay put: put back the entry for the page we're still on.
        window.history.pushState({ ...historySnapshot, search: searchForHistory.current }, '');
        return;
      }
      if (target.emView === 'inventory-management') setInventoryMgmtOpen(true);
      setNavigationCategoryLink(target.category ?? null);
      setNavigationLocationLink(target.location ?? null);
      setFilterLocations(target.filterLocations ?? []);
      setFilterCategories(target.filterCategories ?? []);
      setSearchQuery(target.search ?? '');
      setBrowseAsList(Boolean(target.list));
      setCurrentView(target.emView);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [historySnapshot, confirmLeaveInventoryManagement]);
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (unsavedInventoryChanges.current > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  if (error) return <div className="p-4 text-red-600 font-bold">{error}</div>;

  return (
    <DbProvider db={db}>
      <div className="min-h-screen bg-em-page flex flex-col font-sans text-em-ink">
        {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

        {/** Top Header + Controls (ALT Layout) */}
        <Header
          onHomeClick={() => {
            if (!confirmLeaveInventoryManagement()) return;
            setCurrentView('dashboard');
            clearInventoryFilters();
            clearNavigationTree();
          }}
          onSearchClick={toggleSearchBar}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchFocusRequest={searchFocusRequest}
          onScanClick={() => setScannerOpen(true)}
          onMenuClick={() => setIsMobileMenuOpen(true)}
          userEmail={userEmail}
          onSignOut={onSignOut}
          isAdmin={isAdmin}
          showSearch={currentView !== 'dashboard'}
          viewAsStaff={hasAdminClaim && canViewAsStaff ? viewAsStaff : undefined}
          onToggleViewAsStaff={() => {
            setViewAsStaff(on => !on);
            if (!viewAsStaff && adminViews.has(currentView)) setCurrentView('dashboard');
          }}
        />

        <div className="md:hidden h-[64px]" />
        {hasAdminClaim && canViewAsStaff && viewAsStaff && (
          <div className="flex items-center justify-center gap-3 bg-amber-100 px-4 py-2 text-sm text-amber-900" role="status">
            <span>Viewing as staff (preview only). Admin tools are hidden.</span>
            <button type="button" onClick={() => setViewAsStaff(false)} className="font-semibold underline">Back to admin view</button>
          </div>
        )}
        {syncWarning && <div role="alert" className="bg-amber-100 text-amber-950 px-4 py-3 font-semibold text-sm">{syncWarning}</div>}

        <div className="flex flex-1 items-start">
        <NavigationView
          isAdmin={isAdmin}
          onOpenInventoryManagement={() => openInventoryManagement('EDIT')}
          onOpenImportExport={() => handleNavigationViewChange('import-export')}
          currentView={currentView}
          onViewChange={handleNavigationViewChange}
          onCategoryNavigate={handleCategoryTreeNavigate}
          onLocationNavigate={handleLocationTreeNavigate}
          onOpenBarcodeLabels={() => openBarcodeGenerator()}
          onClearFilters={clearInventoryFilters}
          items={items}
          categoryHierarchyDoc={categoryHierarchyDoc}
          locations={locations}
          activeCategoryLink={navigationCategoryLink}
          activeLocationLink={navigationLocationLink}
          isMobileMenuOpen={isMobileMenuOpen}
          onCloseMobileMenu={() => setIsMobileMenuOpen(false)}
        />

        <div className="flex-grow min-w-0 p-4 md:p-8 max-w-[1920px] mx-auto w-full">
          {isLoading ? (
            <div className="h-screen flex items-center justify-center font-bold text-neutral-400 animate-pulse ">Loading Electro-Mech Database...</div>
          ) : (
            <>
              {currentView === 'dashboard' ? (
                <>
                  <div className="md:hidden">
                    <MobileDashboard
                      items={items}
                      stock={stock}
                      locations={locations}
                      onScanClick={() => setScannerOpen(true)}
                      onFindClick={toggleSearchBar}
                      onMoveClick={() => setMovePickerOpen(true)}
                      onViewAllInventory={() => handleNavigationViewChange('all')}
                      onViewCategories={() => handleNavigationViewChange('categories')}
                      onViewLocations={() => handleNavigationViewChange('locations')}
                      onCycleCountClick={() => handleNavigationViewChange('cycle-count')}
                      onOpenWarehouseSummary={() => handleDashboardSummaryOpen('dashboard-warehouse-load')}
                      onOpenCriticalAlerts={() => handleDashboardSummaryOpen('dashboard-critical-alerts')}
                      onWarehouseClick={handleWarehouseDashboardDrilldown}
                    />
                  </div>

                  <div className="hidden md:block">
                    <Suspense fallback={<div className="text-center py-8">Loading dashboard...</div>}>
                      <DesktopDashboard
                        isAdmin={isAdmin}
                        items={items}
                        stock={stock}
                        locations={locations}
                        onInventoryManagement={() => openInventoryManagement('EDIT')}
                        onImportExportClick={() => handleNavigationViewChange('import-export')}
                        onWarehouseClick={handleWarehouseDashboardDrilldown}
                        onAdminCategories={() => setCurrentView('admin-categories')}
                        onAdminLocations={() => setCurrentView('admin-locations')}
                        onDatabaseManagement={() => setCurrentView('admin-audit')}
                        onActivityClick={() => handleNavigationViewChange('admin-activity')}
                        onExceptionsClick={() => setCurrentView('exceptions')}
                        onCycleCountClick={() => setCurrentView('cycle-count')}
                        onTotalSkuClick={() => handleDashboardSummaryOpen('dashboard-sku')}
                        onWarehouseLoadClick={() => handleDashboardSummaryOpen('dashboard-warehouse-load')}
                        onCriticalAlertsClick={() => handleDashboardSummaryOpen('dashboard-critical-alerts')}
                        onSearch={query => {
                          clearNavigationTree();
                          setSearchQuery(query);
                          setCurrentView('all');
                          setSearchFocusRequest(request => request + 1);
                        }}
                        onScanClick={() => setScannerOpen(true)}
                        onMoveClick={() => setMovePickerOpen(true)}
                        onReceiveClick={isAdmin ? () => openInventoryManagement('ADD') : undefined}
                        onPrintLabelsClick={() => openBarcodeGenerator()}
                      />
                    </Suspense>
                  </div>
                </>
              ) : currentView === 'dashboard-sku' || currentView === 'dashboard-warehouse-load' || currentView === 'dashboard-critical-alerts' ? (
                <Suspense fallback={<div className="text-center py-20">Loading dashboard detail...</div>}>
                  <DashboardMetricDetail
                    view={currentView}
                    items={items}
                    stock={stock}
                    locations={locations}
                    onBack={() => setCurrentView('dashboard')}
                    onOpenLocationInventory={handleWarehouseDashboardDrilldown}
                  />
                </Suspense>
              ) : currentView === 'inventory-management' && isAdmin ? (
                <Suspense fallback={<div className="p-6">Opening Inventory Console…</div>}>
                  <InventoryManagementModal
                    isOpen={isInventoryMgmtOpen}
                    embedded
                    onUnsavedChange={handleUnsavedInventoryChange}
                    onClose={() => { setInventoryMgmtOpen(false); setCurrentView('dashboard'); }}
                    onOpenCatalog={() => { setInventoryMgmtOpen(false); setCurrentView('admin-categories'); }}
                    items={items}
                    stock={stock}
                    purchaseOrders={purchaseOrders}
                    locations={locations}
                    categoryHierarchy={categoryHierarchy}
                    categoryHierarchyDoc={categoryHierarchyDoc}
                    initialMode={inventoryMgmtMode}
                    initialFilters={inventoryMgmtFilters}
                    initialItemIds={inventoryMgmtItemIds}
                    onSave={handleInventoryManagement}
                    onUpsertPurchaseOrder={handleUpsertPurchaseOrder}
                    onOpenItemDetails={(item) => {
                      const canonical = items.find(i => i.id === item.id) ?? item;
                      setItemToEdit(canonical);
                      setEditModalOpen(true);
                    }}
                    onOpenBarcodeGenerator={(itemIds) =>
                      openBarcodeGenerator({
                        selectedItemIds: itemIds,
                        initialPrintType: itemIds.length > 0 ? 'selected' : 'search',
                        zIndexClassName: 'z-[130]',
                      })
                    }
                  />
                </Suspense>
              ) : currentView === 'admin-hub' && isAdmin ? (
                <AdminHub
                  onOpenInventoryConsole={() => openInventoryManagement('EDIT')}
                  onGoToCategories={() => setCurrentView('admin-categories')}
                  onGoToLocations={() => setCurrentView('admin-locations')}
                  onGoToDatabase={() => setCurrentView('admin-audit')}
                  onGoToExceptions={() => setCurrentView('exceptions')}
                  onGoToCycleCount={() => setCurrentView('cycle-count')}
                  onOpenImportExport={() => handleNavigationViewChange('import-export')}
                        />
              ) : currentView === 'admin-categories' && isAdmin ? (
                <>
                  <CatalogTabs section="categories" onOpenProducts={mode => openInventoryManagement(mode)} onSelectSection={section => setCurrentView(section === 'categories' ? 'admin-categories' : 'admin-locations')} />
                  <CategoryManager onBack={() => openInventoryManagement('EDIT')} />
                </>
              ) : currentView === 'admin-locations' && isAdmin ? (
                <>
                <CatalogTabs section="locations" onOpenProducts={mode => openInventoryManagement(mode)} onSelectSection={section => setCurrentView(section === 'categories' ? 'admin-categories' : 'admin-locations')} />
                <LocationManager
                  locations={locations}
                  items={items}
                  stock={stock}
                  onAddLocation={handleAddLocationRecord}
                  onUpdateLocation={handleUpdateLocationRecord}
                  onDeleteLocation={handleDeleteLocationRecord}
                  onReorderLocation={handleReorderLocationRecord}
                  onAddSubLocation={handleAddSubLocation}
                  onRemoveSubLocation={handleRemoveSubLocation}
                  onManageInventory={locId => openInventoryManagement('MOVE', { locations: [locId] })}
                  onPrintLocation={handlePrintLocationLabels}
                  onBack={() => openInventoryManagement('EDIT')}
                />
                </>
              ) : currentView === 'import-export' && isAdmin ? (
                <div className="space-y-5">
                  <div>
                    <div className="mb-1 text-[13px] text-neutral-500">Operations</div>
                    <h1 className="!mb-1 text-[28px] font-bold leading-9 text-em-ink">Import / export</h1>
                    <p className="text-neutral-600">Bring products and quantities in from a CSV, or download the inventory as a CSV for Excel or Google Sheets. To compare with Sage, use <button type="button" onClick={() => setCurrentView('exceptions')} className="font-semibold text-em-red hover:underline">Sage check</button>.</p>
                  </div>
                  <div className="grid items-start gap-5 lg:grid-cols-2">
                    <Suspense fallback={<div className="p-6">Loading…</div>}>
                      <ImportDataModal embedded onClose={() => undefined} onImport={handleImport} />
                    </Suspense>
                    <Suspense fallback={<div className="p-6">Loading…</div>}>
                      <TailoredExportModal embedded onClose={() => undefined} onExport={handleQuickExport} />
                    </Suspense>
                  </div>
                </div>
              ) : currentView === 'admin-activity' && isAdmin ? (
                <Suspense fallback={<div className="text-center py-20">Loading activity…</div>}>
                  <ActivityPage locations={locations} />
                </Suspense>
              ) : currentView === 'admin-audit' && isAdmin ? (
                <Suspense fallback={<div className="text-center py-20">Loading audit tools...</div>}>
                  <DatabaseAudit
                    items={items}
                    stock={stock}
                    onFixItem={handleFixInvalidItem}
                    onDeleteStock={handleDeleteStockEntry}
                    onBack={() => setCurrentView('dashboard')}
                    onTriggerPurge={handlePurgeDatabase}
                    onPurgeLegacyCategoryColors={handlePurgeLegacyCategoryColors}
                  />
                </Suspense>
              ) : currentView === 'exceptions' ? (
                <Suspense fallback={<div className="text-center py-20">Loading Sage check…</div>}>
                  <SageCheck
                    items={items}
                    stock={stock}
                    locations={locations}
                    isAdmin={isAdmin}
                    sageSettings={sageSettings}
                    onImport={handleSageImport}
                    onCountParts={(itemIds, locationId) => { setCountPreset({ itemIds, locationId }); setCurrentView('cycle-count'); }}
                    onSwitchLocations={handleLocationSwitch}
                    onBack={() => setCurrentView('dashboard')}
                    onSelectItem={isAdmin ? id => {
                      const item = items.find(i => i.id === id);
                      if (item) {
                        setItemToEdit(item);
                        setEditModalOpen(true);
                      }
                    } : undefined}
                  />
                </Suspense>
              ) : currentView === 'cycle-count' ? (
                <Suspense fallback={<div className="text-center py-20">Loading cycle count...</div>}>
                  <CycleCountView
                    items={items}
                    stock={stock}
                    locations={locations}
                    categories={Object.keys(categoryHierarchy).filter(cat => cat.toUpperCase() !== 'UNCATEGORIZED')}
                    onBack={() => setCurrentView('dashboard')}
                    onPost={handleCycleCountPost}
                    isAdmin={isAdmin}
                    onApprove={id => handleReviewCycleCount(id, true)}
                    onReject={id => handleReviewCycleCount(id, false)}
                    onCreateSheets={isAdmin ? handleCreateCountSheets : undefined}
                    onEnterSheet={isAdmin ? handleEnterCountSheet : undefined}
                    onVoidSheet={isAdmin ? handleVoidCountSheet : undefined}
                    onUndoCount={isAdmin ? handleUndoCycleCount : undefined}
                    preset={countPreset}
                    onClearPreset={() => setCountPreset(undefined)}
                    openSheetId={scannedSheetId || undefined}
                    onOpenedSheet={clearScannedSheet}
                    key={countPreset ? countPreset.itemIds.join(',') : 'normal'}
                  />
                </Suspense>
              ) : currentView === 'locations' && !browseAsList && !navigationLocationLink && filterLocations.length === 0 && !searchQuery.trim() ? (
                <Suspense fallback={<div className="text-center py-20">Loading locations…</div>}>
                  <LocationsPage
                    items={items}
                    stock={stock}
                    locations={locations}
                    isAdmin={isAdmin}
                    onOpenList={(locationId, bin) => {
                      if (!locationId) { setBrowseAsList(true); return; }
                      handleLocationTreeNavigate(locationId);
                      if (bin) setSearchQuery(bin);
                    }}
                    onMoveStock={() => setMovePickerOpen(true)}
                    onCount={locationId => { setCountPreset({ itemIds: [], locationId }); setCurrentView('cycle-count'); }}
                    onPrintBins={locationId => openBarcodeGenerator({ initialPrintType: 'bins', initialLocationId: locationId })}
                    onManage={isAdmin ? () => setCurrentView('admin-locations') : undefined}
                  />
                </Suspense>
              ) : currentView === 'categories' && !browseAsList && !navigationCategoryLink && filterCategories.length === 0 && !searchQuery.trim() ? (
                <Suspense fallback={<div className="text-center py-20">Loading categories…</div>}>
                  <CategoriesPage
                    items={items}
                    stock={stock}
                    locations={locations}
                    hierarchy={categoryHierarchyDoc || {}}
                    isAdmin={isAdmin}
                    onOpenList={link => { if (link) handleCategoryTreeNavigate(link); else setBrowseAsList(true); }}
                    onOpenItem={itemId => { clearNavigationTree(); setSearchQuery(itemId); setCurrentView('all'); }}
                    onManage={isAdmin ? () => setCurrentView('admin-categories') : undefined}
                  />
                </Suspense>
              ) : (
                <div className="bg-white rounded-xl shadow-sm border border-neutral-200">
                  <Suspense fallback={<div className="text-center py-20">Loading table...</div>}>
                    <InventoryTable
                      isAdmin={isAdmin}
                      items={items}
                      locations={locations}
                      stock={stock}
                      categoryHierarchyMap={categoryHierarchy}
                      selectedItemIds={selectedItemIds}
                      onSelectionChange={id => {
                        const next = new Set(selectedItemIds);
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        setSelectedItemIds(next);
                      }}
                      onSelectAll={(ids, s) => setSelectedItemIds(s ? new Set(ids) : new Set())}
                      onMoveClick={item => {
                        const canonical = items.find(i => i.id === (item as InventoryItem).id) ?? (item as InventoryItem);
                        setItemToMove(canonical);
                        setMoveModalOpen(true);
                      }}
                      onDeleteClick={id => { if (isAdmin) setItemToDelete(id); }}
                      onDuplicateClick={() => { if (isAdmin) setAddItemModalOpen(true); }}
                      onEditClick={item => {
                        if (!isAdmin) return;
                        const canonical = items.find(i => i.id === (item as InventoryItem).id) ?? (item as InventoryItem);
                        setItemToEdit(canonical);
                        setEditModalOpen(true);
                      }}
                      onPrintBarcode={(i: InventoryItem & { locationsWithStock?: { locationName: string }[] }) => setPrintableLabels([{ itemId: i.id, description: i.description, locationName: i.locationsWithStock?.[0]?.locationName || 'SKU' }])}
                      onPrintSpecificLabel={l => setPrintableLabels([l])}
                      onGenerateReportForItem={id => {
                        setReportData([{ ...items.find(i => i.id === id)!, locationName: 'ALL', quantity: 0, source: 'OH' }]);
                      }}
                      onBulkEditClick={() => { if (isAdmin) openInventoryManagement('EDIT', { itemIds: Array.from(selectedItemIds) }); }}
                      view={currentView as any}
                      searchFocusRequest={searchFocusRequest}
                      onSearchChange={setSearchQuery}
                      onScanClick={() => setScannerOpen(true)}
                      searchQuery={searchQuery}
                      navigationCategoryLink={navigationCategoryLink}
                      navigationLocationLink={navigationLocationLink}
                      filterCategories={filterCategories}
                      filterLocations={filterLocations}
                      filterLowStock={filterLowStock}
                      onSetFilterCategories={setFilterCategories}
                      onSetFilterLocations={setFilterLocations}
                      onSetFilterLowStock={setFilterLowStock}
                      onViewChange={v => handleNavigationViewChange(v as ViewType)}
                    />
                  </Suspense>
                </div>
              )}
            </>
          )}
        </div>
        </div>

        {(
        <MobileFooter
          isAdmin={isAdmin}
          onMoveClick={() => setMovePickerOpen(true)}
          onAuditClick={() => isAdmin ? openInventoryManagement('AUDIT') : handleNavigationViewChange('cycle-count')}
          onAddClick={() => {
            setItemToDuplicate(null);
            setAddItemModalOpen(true);
          }}
          onSearchClick={toggleSearchBar}
          onScanClick={() => setScannerOpen(true)}
          onLabelsClick={() => openBarcodeGenerator()}
        />
        )}

        {isAdmin && isAddItemModalOpen && (
          <Suspense fallback={<div className="p-6">Opening Add Item…</div>}>
            <AddItemModal
              onClose={() => setAddItemModalOpen(false)}
              onAddItem={handleAddItem}
              locations={locations}
              existingItemIds={items.map(i => i.id)}
              itemToDuplicate={itemToDuplicate}
              availableCategories={Object.keys(categoryHierarchy).filter(cat => cat.toUpperCase() !== 'UNCATEGORIZED')}
              onShowToast={showToast}
            />
          </Suspense>
        )}

        {/* Modals */}
        {isMovePickerOpen && (
          <Suspense fallback={null}>
            <MovePickerModal
              items={items}
              stock={stock}
              onClose={() => setMovePickerOpen(false)}
              onPick={item => {
                setMovePickerOpen(false);
                setItemToMove(item);
                setMoveModalOpen(true);
              }}
            />
          </Suspense>
        )}
        {isMoveModalOpen && itemToMove && (
          <Suspense fallback={<div className="p-6">Loading Move Stock…</div>}>
            <MoveStockModal item={itemToMove} locations={locations} stock={stock} onClose={() => setMoveModalOpen(false)} onMoveStock={handleMoveStock} />
          </Suspense>
        )}
        {isScannerOpen && (
          <Suspense fallback={<div className="p-6">Opening Scanner…</div>}>
            <BarcodeScannerModal
              isOpen={isScannerOpen}
              onClose={() => setScannerOpen(false)}
              onScan={res => {
                const code = res.trim().toUpperCase();
                const it = items.find(i => i.id.toUpperCase() === code);
                const bin = it ? undefined : findBin(code, knownBins(locations, stock));
                if (it) {
                  setItemToMove(it);
                  setMoveModalOpen(true);
                } else if (bin) {
                  // A bin label: show what's in that bin.
                  clearNavigationTree();
                  setFilterCategories([]);
                  setFilterLowStock(false);
                  setFilterLocations([bin.locationId]);
                  setSearchQuery(bin.bin);
                  setCurrentView('locations');
                  showToast(`Showing ${binLabel(bin.locationName, bin.bin)}.`, 'success');
                } else {
                  showToast(`No part or bin matches ${code}.`, 'error');
                }
                setScannerOpen(false);
              }}
            />
          </Suspense>
        )}
        {printableLabels && (
          <Suspense fallback={<div className="p-6">Rendering Barcode Sheet…</div>}>
            <BarcodeSheetModal labels={printableLabels} onClose={() => setPrintableLabels(null)} />
          </Suspense>
        )}
        {barcodeGeneratorContext && (
          <Suspense fallback={<div className="p-6">Preparing Barcode Generator…</div>}>
            <GenerateBarcodeSheetModal
              onClose={closeBarcodeGenerator}
              onGenerate={handleBarcodeGeneration}
              items={items}
              stock={stock}
              locations={locations}
              selectedItemIds={
                barcodeGeneratorContext.selectedItemIds !== undefined
                  ? new Set(barcodeGeneratorContext.selectedItemIds)
                  : selectedItemIds
              }
              initialPrintType={barcodeGeneratorContext.initialPrintType}
              initialLocationId={barcodeGeneratorContext.initialLocationId}
              zIndexClassName={barcodeGeneratorContext.zIndexClassName}
            />
          </Suspense>
        )}
        {isReportModalOpen && (
          <Suspense fallback={<div className="p-6">Preparing Report…</div>}>
            <GenerateReportModal onClose={() => setReportModalOpen(false)} onGenerate={() => {}} items={items} selectedItemCount={selectedItemIds.size} lowAlertItemCount={0} />
          </Suspense>
        )}
        {reportData && (
          <Suspense fallback={<div className="p-6">Loading Report Preview…</div>}>
            <ReportPreviewModal reportData={reportData} onClose={() => setReportData(null)} onPrintSpecificLabel={l => setPrintableLabels([l])} />
          </Suspense>
        )}

        {itemToPrint && (
          <Suspense fallback={<div className="p-6">Preparing Print…</div>}>
            <SelectPrintLocationModal
              isOpen={!!itemToPrint}
              onClose={() => setItemToPrint(null)}
              onGenerate={label => {
                setPrintableLabels([label]);
                setItemToPrint(null);
              }}
              item={itemToPrint}
              stockLocations={stock.filter(s => s.itemId === itemToPrint.id)}
              locations={locations}
            />
          </Suspense>
        )}

        {/* Edit Item Modal: shown when a single item is selected for editing */}
        {isAdmin && isEditModalOpen && itemToEdit && (
          <Suspense fallback={<div className="p-6">Loading editor…</div>}>
            <EditItemModal
              item={itemToEdit}
              stock={stock.filter(s => s.itemId === itemToEdit.id)}
              locations={locations}
              onClose={() => {
                setEditModalOpen(false);
                setItemToEdit(null);
              }}
              onEditItem={handleEditItem}
              onDelete={() => {
                if (itemToEdit) handleDeleteItem(itemToEdit.id);
              }}
              onPrintSpecificLabel={(label) => {
                setPrintableLabels([label]);
              }}
              fieldToFocus={null}
            />
          </Suspense>
        )}
      </div>
    </DbProvider>
  );
};

export default App;
