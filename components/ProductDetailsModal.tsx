
import React from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import RecentActivity from './RecentActivity';
import type { Location } from '../types';
import { binLabel } from '../utils/sageImport';
import { InventoryItemUI, PrintableLabel } from '../types';
import { XMarkIcon } from './icons/XMarkIcon';
import { BarcodeIcon } from './icons/BarcodeIcon';
import { PencilSquareIcon } from './icons/PencilSquareIcon';
import { ArrowRightLeftIcon } from './icons/ArrowRightLeftIcon';

interface ProductDetailsModalProps {
    item: InventoryItemUI;
    onClose: () => void;
    onPrintSpecificLabel: (label: PrintableLabel) => void;
    onSetFilterCategory: (categories: string[]) => void;
    onEdit?: () => void;
    onMove?: () => void;
    /** For naming locations in the part's history. */
    locations?: Location[];
}

const ProductDetailsModal: React.FC<ProductDetailsModalProps> = ({ item, onClose, onPrintSpecificLabel, onSetFilterCategory, onEdit, onMove, locations = [] }) => {
    const dialogRef = useDialogFocus(true, onClose);
    
    const usageList = item.priorUsage?.map(u => ({ year: u.year, value: u.usage })) || [];
    const primarySubCategory = item.subCategory3 || item.subCategory;
    
    // Conditional Rendering Logic
    const hasHistory = usageList.length > 0;
    const hasETR = item.etr && item.etr !== 'N/A';
    const showMetrics = hasHistory || hasETR;

    return (
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={item.description || item.id} className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-[65] p-0 md:p-4 animate-fade-in-down" onClick={onClose}>
            <div 
                className="bg-neutral-50 w-full h-full md:h-auto md:max-h-[90vh] md:rounded-2xl shadow-2xl md:max-w-6xl overflow-hidden flex flex-col"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Sticky Header Action Bar */}
                <div className="flex justify-between items-center px-4 py-3 bg-white border-b border-neutral-200 shrink-0 z-20 sticky top-0">
                    <div className="text-lg md:text-xl font-semibold text-em-ink tracking-tight flex items-center gap-2 min-w-0 flex-1 mr-4">
                        <span className="truncate">{item.description}</span>
                    </div>
                    <div className="flex gap-2 shrink-0">
                        {onEdit && <button onClick={onEdit} aria-label="Edit" className="flex items-center gap-1.5 h-9 px-3 text-sm font-semibold text-em-ink bg-white hover:bg-neutral-50 rounded-md border border-neutral-300">
                             <PencilSquareIcon className="w-4 h-4" />
                             <span className="hidden sm:inline">Edit</span>
                        </button>}
                        {onMove && <button onClick={onMove} aria-label="Move" className="flex items-center gap-1.5 h-9 px-3 text-sm font-semibold text-white bg-em-red hover:bg-em-red-dark rounded-md">
                             <ArrowRightLeftIcon className="w-4 h-4" />
                             <span className="hidden sm:inline">Move</span>
                        </button>}
                         <button onClick={onClose} aria-label="Close" className="flex items-center gap-1.5 h-9 px-3 text-sm font-semibold text-em-ink bg-white hover:bg-neutral-50 rounded-md border border-neutral-300">
                            <XMarkIcon className="w-4 h-4" />
                            <span className="hidden sm:inline">Close</span>
                        </button>
                    </div>
                </div>

                <div className="flex-grow overflow-y-auto p-4 md:p-8 bg-neutral-50">
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-6 md:gap-8">
                        
                        {/* LEFT COLUMN (Sidebar info) */}
                        <div className="md:col-span-4 flex flex-col gap-4 md:sticky md:top-0 self-start">
                            
                            {/* Header Info */}
                            <div className="md:pr-4">
                                <h1 className="font-mono text-lg md:text-xl font-semibold text-neutral-800 leading-tight mb-3">
                                    {item.id}
                                </h1>
                                <div className="flex flex-wrap items-center gap-3 mb-2">
                                    {/* Promoted Quantity Display (Since cards might be hidden) */}
                                    <div className="flex items-center gap-2">
                                        <span className="text-xs font-bold text-neutral-700 tracking-wide">QTY:</span>
                                        <span className={`text-base font-bold ${item.isLowStock ? 'text-em-red' : 'text-neutral-900'}`}>
                                            {item.totalQuantity}
                                        </span>
                                    </div>
                                    <span className="text-neutral-700">|</span>
                                    <button 
                                        onClick={() => { 
                                            onSetFilterCategory([primarySubCategory ? `${item.category}|${primarySubCategory}` : item.category]);
                                            onClose();
                                        }}
                                        className="text-xs font-bold text-white bg-neutral-800 px-2 py-0.5 rounded hover:bg-neutral-700 transition-colors tracking-wide"
                                    >
                                        {item.category} {primarySubCategory && ` / ${primarySubCategory}`}
                                    </button>
                                </div>
                            </div>

                            {/* Metrics Grid - Conditional Rendering */}
                            {showMetrics && (
                                <div className={`grid gap-3 ${hasHistory && hasETR ? 'grid-cols-2 md:grid-cols-1' : 'grid-cols-1'}`}>
                                    
                                    {/* Historical Usage Card */}
                                    {hasHistory && (
                                        <div className="bg-white rounded-xl p-4 border border-neutral-200 shadow-sm h-full">
                                            <div className="text-xs font-bold text-neutral-500 mb-2">History</div>
                                            <div className="space-y-1">
                                                {usageList.map((u, i) => (
                                                    <div key={i} className="flex justify-between items-center text-sm font-bold text-neutral-700 border-b border-neutral-100 last:border-0 pb-1 last:pb-0">
                                                        <span>{u.year}</span>
                                                        <span>{u.value}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {/* ETR Card */}
                                    {hasETR && (
                                        <div className="bg-white rounded-xl p-4 border border-neutral-200 shadow-sm flex flex-col justify-center h-full">
                                            <div className="text-xs font-bold text-neutral-500 mb-1">Est. Remaining</div>
                                            <div className="text-2xl font-bold text-neutral-900">
                                                {item.etr.split(' ')[0]}
                                                <span className="text-xs font-bold text-neutral-700 ml-1 align-middle">
                                                    {item.etr.includes('MONTH') ? 'MONTHS' : ''}
                                                </span>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* RIGHT COLUMN (Stock Locations) */}
                        <div className="md:col-span-8">
                             {item.isLowStock && (
                                <div className="mb-4 bg-red-50 border border-red-100 rounded-lg p-3 flex items-start gap-3 animate-pulse">
                                    <div className="p-1 bg-red-100 rounded-full text-red-600 shrink-0">
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                                            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                                        </svg>
                                    </div>
                                    <div>
                                        <h4 className="text-sm font-bold text-red-800 ">Low Stock Alert</h4>
                                        <p className="text-xs text-red-600 font-medium">
                                            Current quantity ({item.totalQuantity}) is at or below the alert threshold ({item.lowAlertQuantity}).
                                        </p>
                                    </div>
                                </div>
                            )}

                            <h3 className={`text-sm font-bold text-neutral-500 mb-3 ${!showMetrics ? 'mt-4 md:mt-0' : ''}`}>
                                Stock Locations
                            </h3>
                            
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {item.locationsWithStock.length === 0 ? (
                                    <div className="col-span-full p-8 bg-white rounded-xl border border-dashed border-neutral-300 text-center">
                                        <p className="text-neutral-700 font-bold">No stock recorded</p>
                                    </div>
                                ) : (
                                    item.locationsWithStock.map((locStock, index) => (
                                        <div 
                                            key={index} 
                                            className="bg-white rounded-xl p-4 border border-neutral-200 shadow-sm hover:shadow-md transition-all duration-200 flex flex-col justify-between h-full group border-l-4 hover:border-l-em-red"
                                            style={{ borderLeftColor: index % 2 === 0 ? undefined : 'transparent' }} // Alternating or just cleaner default
                                        >
                                            <div className="flex justify-between items-start mb-2">
                                                <div>
                                                    <div className="text-xl font-bold text-neutral-900 leading-none">{locStock.locationName}</div>
                                                    <div className="text-xs font-bold text-black mt-1 bg-neutral-100 inline-block px-1.5 py-0.5 rounded font-mono">
                                                        {binLabel(locStock.locationName, locStock.subLocationDetail)}
                                                    </div>
                                                </div>
                                                <div className={`text-2xl font-bold ${item.isLowStock ? 'text-em-red' : 'text-neutral-800'}`}>
                                                    {locStock.quantity}
                                                </div>
                                            </div>
                                            
                                            <div className="pt-3 border-t border-neutral-50 flex justify-between items-end mt-2">
                                                <div className="text-sm font-bold text-black ">
                                                    {locStock.source === 'PO' ? `Received${locStock.poNumber ? ` · PO ${locStock.poNumber}` : ' on PO'}` : 'On hand'}
                                                </div>
                                                <button 
                                                    onClick={() => onPrintSpecificLabel({ 
                                                        itemId: item.id, 
                                                        description: item.description, 
                                                        locationName: locStock.locationName, 
                                                        subLocationDetail: locStock.subLocationDetail 
                                                    })} 
                                                    className="flex items-center gap-1.5 bg-neutral-50 hover:bg-neutral-100 text-black hover:text-neutral-900 px-2 py-1.5 rounded text-base font-bold transition-colors"
                                                    title="Print Label"
                                                >
                                                    <BarcodeIcon className="w-6 h-6" /> 
                                                    <span>Label</span>
                                                </button>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>

                            <h3 className="mt-6 mb-3 text-sm font-bold text-neutral-500">History</h3>
                            <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
                                <RecentActivity locations={locations} itemId={item.id} max={15} emptyText="No moves or counts recorded for this part yet." />
                            </div>
                        </div>
                    </div>
                    {/* Spacer for bottom scrolling */}
                    <div className="h-8 md:h-0"></div>
                </div>
            </div>
        </div>
    );
};

export default ProductDetailsModal;
